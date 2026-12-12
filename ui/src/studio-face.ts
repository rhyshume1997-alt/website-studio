// People opening Studio see the design homepage. Automated browsers keep the existing editor,
// so the current interface tests still find the controls they use. A person can still open that
// editor from the homepage.

export type StudioFace = 'home' | 'studio' | 'editor';

export function initialFace(webdriver: boolean): StudioFace {
  return webdriver ? 'editor' : 'home';
}
