import { createHash, randomInt } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { PublicError } from './config.ts';
import type {
  DesktopMobile,
  MobilePermission,
  MobileReview,
  PairState,
  PhoneStatus,
  Verdict,
} from '../shared/mobile.ts';

export const invitationMs = 5 * 60_000,
  connectionMs = 8 * 60 * 60_000;
export const isUuid = (v: unknown): v is string =>
  typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(v);
const hash = (secret: string) => createHash('sha256').update(secret).digest();
const validSecret = (v: unknown): v is string => typeof v === 'string' && /^[a-zA-Z0-9_-]{43}$/.test(v);
const expired = () => new PublicError(410, '连接已结束或已过期，请在桌面重新配对。');
type PairRow = {
  id: string;
  project: string;
  owner: string;
  phone: string | null;
  code: string | null;
  permission: MobilePermission | null;
  expiresAt: number;
  activity: number;
  title: string;
  versionId: string | null;
};
const pairSelect = `SELECT m.id,m.project_id AS project,p.visitor_id AS owner,m.phone_id AS phone,m.compare_code AS code,
 m.permission,m.expires_at AS expiresAt,m.activity,p.title,p.current_version_id AS versionId FROM mobile_pairs m JOIN projects p ON m.project_id=p.id`;
function describe(row: PairRow): PairState {
  return {
    id: row.id,
    phase: row.permission ? 'active' : row.phone ? 'claimed' : 'invited',
    expiresAt: row.expiresAt,
    permission: row.permission,
    code: row.permission ? null : row.code,
    activity: row.activity,
  };
}
export class MobileAccess {
  constructor(private db: DatabaseSync) {}
  private project(owner: string, id: string) {
    const p = this.db
      .prepare('SELECT current_version_id AS version FROM projects WHERE id=? AND visitor_id=?')
      .get(id, owner);
    if (!p) throw new PublicError(404, '找不到项目。');
    return p.version as string | null;
  }
  private link(id: string): PairRow {
    const row = this.db.prepare(pairSelect + ' WHERE m.id=? AND m.expires_at>?').get(id, Date.now()) as
      PairRow | undefined;
    if (!row) throw expired();
    return row;
  }
  private review(version: string | null): MobileReview | null {
    if (!version) return null;
    return (
      (this.db
        .prepare(
          'SELECT r.version_id AS versionId,v.version_no AS number,r.verdict,r.note,r.reviewed_at AS at,r.width,r.height,r.revision FROM mobile_reviews r JOIN versions v ON v.id=r.version_id WHERE r.version_id=?',
        )
        .get(version) as MobileReview | undefined) ?? null
    );
  }
  desktop(owner: string, project: string, selected?: string): DesktopMobile {
    const version = this.project(owner, project);
    if (
      selected &&
      selected !== version &&
      !this.db.prepare('SELECT 1 FROM versions WHERE id=? AND project_id=?').get(selected, project)
    )
      throw new PublicError(404, '找不到这个项目的版本。');
    const row = this.db
      .prepare(pairSelect + ' WHERE m.project_id=? AND m.expires_at>?')
      .get(project, Date.now()) as PairRow | undefined;
    return { pair: row ? describe(row) : null, review: this.review(selected ?? version) };
  }
  issue(owner: string, project: string, id: unknown, secret: unknown) {
    this.project(owner, project);
    if (!isUuid(id) || !validSecret(secret)) throw new PublicError(400, '配对参数无效。');
    const now = Date.now(),
      digest = hash(secret);
    const prior = this.db
      .prepare('SELECT id,expires_at AS until,invite_hash FROM mobile_pairs WHERE project_id=?')
      .get(project);
    if (prior?.id === id) {
      if (Number(prior.until) <= now) throw expired();
      if (prior.invite_hash && !Buffer.from(prior.invite_hash as Uint8Array).equals(digest))
        throw new PublicError(409, '请重新生成配对码。');
      return this.desktop(owner, project);
    }
    const used = this.db.prepare('SELECT 1 FROM mobile_pairs WHERE id=?').get(id);
    if (used || (prior && Number(prior.until) > now)) throw new PublicError(409, '已有配对，请先结束它。');
    this.db
      .prepare(
        `INSERT INTO mobile_pairs(project_id,id,invite_hash,expires_at) VALUES(?,?,?,?)
      ON CONFLICT(project_id) DO UPDATE SET id=excluded.id,invite_hash=excluded.invite_hash,phone_id=NULL,compare_code=NULL,
      permission=NULL,expires_at=excluded.expires_at,activity=0`,
      )
      .run(project, id, digest, now + invitationMs);
    return this.desktop(owner, project);
  }
  claim(phone: string, id: string, secret: unknown) {
    const row = this.link(id);
    if (row.owner === phone) throw new PublicError(409, '请用另一台设备或独立浏览器打开配对链接。');
    if (row.phone === phone) return this.status(phone, id);
    if (!validSecret(secret) || row.phone) throw new PublicError(403, '配对码无效或已被使用。');
    const ok = this.db
      .prepare(
        `UPDATE mobile_pairs SET invite_hash=NULL,phone_id=?,compare_code=?
      WHERE id=? AND invite_hash=? AND phone_id IS NULL AND expires_at>?`,
      )
      .run(phone, String(randomInt(0, 1_000_000)).padStart(6, '0'), id, hash(secret), Date.now());
    if (!ok.changes) throw new PublicError(403, '配对码无效或已被使用。');
    return this.status(phone, id);
  }
  approve(owner: string, project: string, id: string, code: unknown, permission: unknown) {
    this.project(owner, project);
    const row = this.link(id);
    if (row.owner !== owner || row.project !== project) throw new PublicError(404, '找不到配对。');
    if (
      (permission !== 'view' && permission !== 'control') ||
      typeof code !== 'string' ||
      code !== row.code ||
      !row.phone
    )
      throw new PublicError(409, '请先核对手机和桌面的六位数字。');
    if (row.permission && row.permission !== permission)
      throw new PublicError(409, '权限已确认，更改权限需重新配对。');
    if (!row.permission)
      this.db
        .prepare(
          'UPDATE mobile_pairs SET permission=?,expires_at=? WHERE id=? AND phone_id=? AND permission IS NULL',
        )
        .run(permission, Date.now() + connectionMs, id, row.phone);
    return this.desktop(owner, project);
  }
  revoke(owner: string, project: string, id: string) {
    this.project(owner, project);
    this.db
      .prepare(
        'UPDATE mobile_pairs SET expires_at=0,invite_hash=NULL,phone_id=NULL,compare_code=NULL,permission=NULL WHERE project_id=? AND id=?',
      )
      .run(project, id);
    return this.desktop(owner, project);
  }
  granted(phone: string, id: string, write = false) {
    const row = this.link(id);
    if (row.phone !== phone || !row.permission || (write && row.permission !== 'control'))
      throw new PublicError(403, '此设备未获相应项目权限。');
    return row;
  }
  status(phone: string, id: string): PhoneStatus {
    const row = this.link(id),
      validFor = Math.max(0, row.expiresAt - Date.now());
    if (!row.phone) return { phase: 'invited', expiresAt: row.expiresAt, validFor, code: null };
    if (row.phone !== phone) throw new PublicError(403, '这个配对已绑定其他设备。');
    if (!row.permission) return { phase: 'claimed', expiresAt: row.expiresAt, validFor, code: row.code };
    const marker = this.db
      .prepare(
        `SELECT
      (SELECT id||':'||revision FROM runs WHERE project_id=? ORDER BY created_at DESC,rowid DESC LIMIT 1) AS tail,
      (SELECT id||':'||revision FROM runs WHERE project_id=? AND drained=0 AND waiting=0 LIMIT 1) AS active`,
      )
      .get(row.project, row.project)!;
    return {
      phase: 'active',
      permission: row.permission,
      expiresAt: row.expiresAt,
      validFor,
      title: row.title,
      versionId: row.versionId,
      busy: !!marker.active,
      activeId: marker.active ? String(marker.active).split(':')[0] : null,
      stamp: JSON.stringify([marker.tail, marker.active, row.versionId, row.activity]),
      review: this.review(row.versionId),
    };
  }
  touch(id: string) {
    this.db.prepare('UPDATE mobile_pairs SET activity=activity+1 WHERE id=?').run(id);
  }
  record(
    phone: string,
    id: string,
    body: {
      versionId?: unknown;
      verdict?: unknown;
      note?: unknown;
      width?: unknown;
      height?: unknown;
      expectedRevision?: unknown;
    },
    newRevision = false,
  ) {
    const row = this.granted(phone, id, true),
      { versionId, verdict, note, width, height, expectedRevision } = body;
    if (!row.versionId || row.versionId !== versionId)
      throw new PublicError(409, '已有新版本，请在新预览中重新验收。');
    const dimension = (v: unknown): v is number =>
      typeof v === 'number' && Number.isInteger(v) && v > 0 && v <= 16000;
    if (
      (verdict !== 'pass' && verdict !== 'changes') ||
      typeof note !== 'string' ||
      note.length > 500 ||
      (verdict === 'changes' && !note.trim()) ||
      !dimension(width) ||
      !dimension(height) ||
      !Number.isSafeInteger(expectedRevision)
    )
      throw new PublicError(400, '请打开预览并填写有效的验收结果，需调整时请说明原因（最多 500 字）。');
    const prior = this.review(row.versionId);
    if (
      !newRevision && prior?.verdict === verdict &&
      prior.note === note.trim() &&
      prior.width === width &&
      prior.height === height
    )
      return prior;
    if ((prior?.revision ?? 0) !== expectedRevision)
      throw new PublicError(409, '验收记录已更新，请查看最新结果后重试。');
    this.db
      .prepare(
        `INSERT INTO mobile_reviews(version_id,verdict,note,reviewed_at,width,height,revision) VALUES(?,?,?,?,?,?,1)
      ON CONFLICT(version_id) DO UPDATE SET verdict=excluded.verdict,note=excluded.note,reviewed_at=excluded.reviewed_at,
      width=excluded.width,height=excluded.height,revision=mobile_reviews.revision+1`,
      )
      .run(row.versionId, verdict as Verdict, note.trim(), Date.now(), width, height);
    this.touch(id);
    return this.review(row.versionId)!;
  }
}
