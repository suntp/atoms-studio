export const officialMarket = 'anthropics/claude-plugins-official';
export type MarketEntry = { name: string; description: string; category: string; publisher: string };
export type SkillDoc = { id: string; name: string; description: string; instructions: string };
export type InstalledSkill = SkillDoc & { source: string; enabled: boolean };
export type Shelf = { sources: string[]; skills: InstalledSkill[] };
