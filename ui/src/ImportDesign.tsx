// Paste a reference, a prompt, or component code. Studio stores a request for the connected
// agent, or hands code to the existing reviewed insert. It does not fetch the address or invent a component.
import { useState } from 'react';
import { api } from './api.ts';
import { requestState } from './request-state.ts';

export function ImportDesign({ agentsOn, canInsert, onClose, onUseCode }: {
  agentsOn: boolean;
  canInsert: boolean;
  onClose: () => void;
  onUseCode: (code: string) => void;
}) {
  const [text, setText] = useState('');
  const [note, setNote] = useState('');
  const code = /<\/?[a-z]|function |const |import |export |className=|@keyframes/i.test(text);

  const saveRequest = async () => {
    const body = text.trim();
    await api.post('/api/library/requests', { kind: 'component', reference: body.slice(0, 180), prompt: body });
    const state = requestState('open', null, agentsOn);
    setNote(`${state.label}. ${state.detail}`);
    setText('');
  };

  return (
    <div className="modal" role="dialog" aria-modal="true" aria-labelledby="import-design-title">
      <div className="modal-body">
        <h2 id="import-design-title">Import a design</h2>
        <p className="hint">Paste a component address, a design prompt, React or TypeScript, a registry item, or HTML and CSS. Studio does not open the address, and it does not generate a component when no agent is connected.</p>
        <textarea value={text} onChange={(e) => setText(e.target.value)} rows={12} aria-label="Design to import" placeholder="https://21st.dev/… or the component code" />
        {note && <p role="status">{note}</p>}
        <div className="row-actions">
          {code && <button type="button" className="primary" disabled={!canInsert} title={canInsert ? 'Opens the existing review before anything is written' : 'Click the place on the page first'} onClick={() => onUseCode(text)}>Review and insert</button>}
          <button type="button" className="primary" disabled={!text.trim()} onClick={() => void saveRequest().catch((e: Error) => setNote(e.message))}>Save as a request</button>
          <button type="button" onClick={onClose}>Close</button>
        </div>
        <p className="hint">Code is checked for its licence and dependencies in the existing insert review, then you can keep it in your library. A request stays waiting until your agent answers. Restricted sites are never signed into.</p>
      </div>
    </div>
  );
}
