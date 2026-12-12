// How a library request is described. Studio does not generate the component itself, so an open
// request stays "waiting" until an agent answers. There is no "being worked on" state to invent.

export function requestState(status: 'open' | 'done' | 'cancelled', pieceId: string | null, agentsOn: boolean): { label: string; detail: string } {
  if (status === 'cancelled') return { label: 'Cancelled', detail: 'This request was cancelled.' };
  if (status === 'done' && pieceId) return { label: 'In your library', detail: 'Open it in the workshop, then apply it to the page.' };
  if (status === 'done') return { label: 'Ready for review', detail: 'The answer is saved. Open it from the library.' };
  if (agentsOn) return { label: 'Waiting for an agent', detail: 'An agent with access can answer this. Studio is not generating it.' };
  return { label: 'Waiting', detail: 'No agent is connected. Copy this request into your agent, then bring the component back. Studio will not invent one.' };
}
