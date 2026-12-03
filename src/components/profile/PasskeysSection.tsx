import { useCallback, useEffect, useState } from 'react';
import { useAuth, type Passkey } from '../../context/auth';
import { notify } from '../../lib/notify';
import ProfileDisclosure from './ProfileDisclosure';
import '../../styles/auth-providers.css';

// Profile → You → Passkeys: list, add, rename and remove the athlete's
// passkeys (R5). Shown on the same rule as the sign-in button — an Apple OS,
// WebAuthn, and GoTrue's switch on — and otherwise not at all, so nobody is
// shown a control their device cannot use.
//
// Collapsed by default, like every set-once section here, and the hint states
// what a passkey does without asking for one: there is no banner, badge or
// nudge anywhere else (R20). The one claim it makes is the iPhone app,
// because for an account with no password that is the factual way in.
//
// Remove asks first and names the passkey: the list can hold several with
// similar names (two Macs), and a removed one cannot be brought back — the
// device would have to enrol again.

const FALLBACK_NAME = 'Passkey';
const MAX_NAME = 120; // GoTrue's friendly_name limit.

const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });

export default function PasskeysSection() {
  const { passkeysOffered, passkeys: actions } = useAuth();
  const [list, setList] = useState<Passkey[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const reload = useCallback(async () => {
    const result = await actions.list();
    if (result.error === null) setList(result.passkeys);
    else setError(result.error);
  }, [actions]);

  useEffect(() => {
    if (passkeysOffered) void reload();
  }, [passkeysOffered, reload]);

  if (!passkeysOffered) return null;

  const add = async () => {
    setAdding(true);
    setError(null);
    const err = await actions.add();
    if (err) setError(err);
    await reload();
    setAdding(false);
  };

  const saveName = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!renaming) return;
    const name = renaming.name.trim();
    if (!name) return;
    setBusy(true);
    setError(null);
    const err = await actions.rename(renaming.id, name);
    if (err) setError(err);
    else {
      setList(prev => prev && prev.map(p => (p.id === renaming.id ? { ...p, name } : p)));
      setRenaming(null);
    }
    setBusy(false);
  };

  const remove = async (passkey: Passkey) => {
    setBusy(true);
    setError(null);
    const err = await actions.remove(passkey.id);
    if (err) {
      // The client cannot tell whether it went, so show the server's list.
      const current = await actions.list();
      if (current.error === null) setList(current.passkeys);
      setError(err);
    } else {
      setList(prev => prev && prev.filter(p => p.id !== passkey.id));
      setRemoving(null);
      notify('Passkey removed');
    }
    setBusy(false);
  };

  const status = list === null
    ? undefined
    : list.length === 0 ? 'None' : `${list.length} passkey${list.length === 1 ? '' : 's'}`;

  return (
    <ProfileDisclosure title="Passkeys" status={status}>
      <p className="profile-hint">
        Sign in with Face ID or Touch ID instead of a password. A passkey saved
        to iCloud Keychain also signs you in to the Apex iPhone app (version 1.1
        or later).
      </p>

      {list && list.length > 0 && (
        <ul className="passkey-list" data-testid="passkey-list">
          {list.map(p => {
            const name = p.name || FALLBACK_NAME;
            return (
              <li key={p.id} className="passkey-row" data-testid="passkey-row">
                {renaming?.id === p.id ? (
                  <form className="passkey-row passkey-row__rename" onSubmit={saveName}>
                    <input
                      className="auth-input passkey-row__rename"
                      value={renaming.name}
                      onChange={e => setRenaming({ id: p.id, name: e.target.value })}
                      maxLength={MAX_NAME}
                      aria-label={`New name for ${name}`}
                      disabled={busy}
                    />
                    <button type="submit" className="btn-today" disabled={busy || !renaming.name.trim()}>Save</button>
                    <button type="button" className="btn-today" disabled={busy} onClick={() => setRenaming(null)}>Cancel</button>
                  </form>
                ) : (
                  <>
                    <p className="profile-hint passkey-row__text">
                      <span className="passkey-row__name">{name}</span>
                      {' · added '}{day(p.createdAt)}
                      {p.lastUsedAt ? ` · last used ${day(p.lastUsedAt)}` : ' · never used'}
                    </p>
                    <button
                      type="button"
                      className="btn-today"
                      onClick={() => { setRenaming({ id: p.id, name: p.name }); setRemoving(null); }}
                      aria-label={`Rename ${name}`}
                    >
                      Rename
                    </button>
                    <button
                      type="button"
                      className="btn-today"
                      onClick={() => { setRemoving(p.id); setRenaming(null); }}
                      aria-label={`Remove ${name}`}
                    >
                      Remove
                    </button>
                  </>
                )}
                {removing === p.id && (
                  <div className="passkey-confirm" role="group" aria-label={`Remove ${name}?`}>
                    <p className="profile-hint passkey-confirm__text">
                      Remove “{name}”? It will stop signing you in, on every device that holds it.
                    </p>
                    <div className="passkey-confirm__actions">
                      <button type="button" className="btn-today account-data__danger" disabled={busy} onClick={() => remove(p)}>
                        Remove passkey
                      </button>
                      <button type="button" className="btn-today" disabled={busy} onClick={() => setRemoving(null)}>
                        Cancel
                      </button>
                    </div>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {error && <p className="auth-error" data-testid="passkeys-error">{error}</p>}

      <button type="button" className="btn-today" onClick={add} disabled={adding}>
        {adding ? 'Waiting for your passkey…' : 'Add a passkey'}
      </button>
    </ProfileDisclosure>
  );
}
