/**
 * A deck's tabs: Cards, Plan, Tags, Tune, Check, Playtest and Chat. The tabs
 * the deck used to have still lead somewhere - Health into Check, Collection
 * into Cards with your copies showing, the old Suggestions into Tune - so
 * links, tours and saved places keep working. Pure.
 */

export type DeckTab = 'cards' | 'plan' | 'tags' | 'tune' | 'check' | 'playtest' | 'chat';

/** Where on a tab to land: a section to scroll to. */
export interface TabPlace {
  tab: DeckTab;
  /** Cards: show which cards you own and where (was the Collection tab). */
  copies?: boolean;
  /** An element id to scroll to once the tab shows. */
  anchor?: string;
}

export const DECK_TABS: Array<[DeckTab, string]> = [['cards', 'Cards'], ['plan', 'Plan'], ['tags', 'Tags'], ['tune', 'Tune'], ['check', 'Check'], ['playtest', 'Playtest'], ['chat', 'Chat']];

/** Any tab name, old or new, as the place it now is. */
export function placeOf(tab: string): TabPlace {
  switch (tab) {
    case 'cards': case 'plan': case 'tags': case 'tune': case 'playtest': case 'chat': return { tab };
    case 'check': case 'health': return { tab: 'check' };
    case 'collection': return { tab: 'cards', copies: true, anchor: 'your-copies' };
    case 'suggestions': case 'build': return { tab: 'tune' };
    default: return { tab: 'cards' };
  }
}
