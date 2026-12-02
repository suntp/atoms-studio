import { parseFrontmatter, type SkillFrontmatter } from '@earendil-works/pi-coding-agent';

export function skillMetadata(text: string, fallback: { name: string; description: string }) {
  let metadata: SkillFrontmatter = {};
  try {
    metadata = parseFrontmatter<SkillFrontmatter>(text).frontmatter;
  } catch {
    /* Legacy plain-text documents retain their saved metadata. */
  }
  const field = (key: 'name' | 'description', max: number) => {
    const value = metadata?.[key];
    return typeof value === 'string' && value.trim() && value.trim().length <= max
      ? value.trim()
      : fallback[key];
  };
  return {
    name: field('name', 100),
    description: field('description', 1024),
    disableModelInvocation: metadata?.['disable-model-invocation'] === true,
  };
}
