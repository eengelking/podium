// Create user on Admin > People (#587, #1390): a name and any number of groups, picked by search and shown as one row of chips.
// A pick that includes Administrators asks first.
import { useRef, useState, type FormEvent } from "react";
import { AdminError, type AdminApi, type ConfigFile, type GroupPick, type PersonRow } from "./adminApi";
import { ADMINISTRATORS, groupPickLine, plural } from "./groupWords";
import { AskCallout } from "./membership";
import type { Created } from "./OnceBox";
import { Panel, Section } from "./Page";
import { PickedChips, PickedDialog } from "./PickedGroups";
import { SearchPick } from "./SearchPick";
import { failText, lockOn401 } from "./useList";

export function CreateUser(props: { api: AdminApi; onCreated: (c: Created) => void; onAdded: () => void; onLocked: () => void }) {
  const { api, onLocked } = props;
  const [name, setName] = useState("");
  const [groups, setGroups] = useState<GroupPick[]>([]);
  const [ask, setAsk] = useState(false);
  const [err, setErr] = useState("");
  const [invalid, setInvalid] = useState(false);
  const [removed, setRemoved] = useState("");
  const [all, setAll] = useState(false);
  const [focusAfter, setFocusAfter] = useState<number | null>(null);
  const nameField = useRef<HTMLInputElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const form = useRef<HTMLFormElement>(null);

  const create = async () => {
    setAsk(false);
    try {
      const out = await api<{ person: PersonRow; token: string; config?: ConfigFile; configError?: string }>("POST", "/people", { name: name.trim(), groupIds: groups.map((g) => g.id) });
      setName("");
      setGroups([]);
      setRemoved("");
      props.onCreated({ name: out.person.name, kind: "created", token: out.token, config: out.config, configError: out.configError });
      props.onAdded();
    } catch (e) {
      if (lockOn401(e, onLocked)) return;
      setErr(failText(e));
      // A 404 is a picked group that has gone, so the name is not what is wrong.
      setInvalid(e instanceof AdminError && e.status < 500 && e.status !== 404);
    }
    nameField.current?.focus();
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      setErr("Enter a name.");
      setInvalid(true);
      return nameField.current?.focus();
    }
    setErr("");
    setInvalid(false);
    if (groups.some((g) => g.name === ADMINISTRATORS)) setAsk(true);
    else void create();
  };
  const pick = (next: GroupPick[]) => {
    setGroups(next);
    setAsk(false);
  };
  const status = (gone: GroupPick, left: number) => setRemoved(`Removed ${gone.name}. ${left ? `${plural(left, "group", "groups")} chosen.` : "No group chosen."}`);
  const removeAt = (index: number) => {
    const left = groups.filter((_, i) => i !== index);
    status(groups[index]!, left.length);
    pick(left);
    if (left.length) setFocusAfter(index);
    else search.current?.focus();
  };
  const closeAll = () => {
    setAll(false);
    // When every pick fits again there is no "+N more" to go back to.
    (form.current?.querySelector<HTMLElement>(".sg-more") ?? search.current)?.focus();
  };

  return (
    <Section id="admin-create-h" title="Create user" help="Adds the person and makes their token and, with TLS on, their reporter config. Both are shown once, right after you create them.">
      <Panel className="mm-pop">
        <form ref={form} className="tool alone sg-create" onSubmit={submit} autoComplete="off">
          <div className="f grow">
            <label htmlFor="admin-new-name">Name</label>
            <input
              ref={nameField}
              className="field"
              id="admin-new-name"
              placeholder="Full name, as it should appear"
              maxLength={48}
              value={name}
              aria-invalid={invalid || undefined}
              onChange={(e) => {
                setName(e.target.value);
                // The question names the person and takes the focus when its words change, so it closes while the name is edited.
                setAsk(false);
              }}
            />
          </div>
          <SearchPick<GroupPick>
            api={api}
            id="new-g"
            label="Groups (optional)"
            one="group"
            many="groups"
            path="/groups/pick"
            params={{ have: groups.map((g) => g.id).join(",") }}
            inputRef={search}
            status={removed}
            onError={(e) => lockOn401(e, onLocked)}
            option={(g) => ({
              key: g.id,
              name: g.name,
              sub: groupPickLine(g),
              off: g.has ? "Already chosen" : "",
            })}
            onPick={(g) => {
              setRemoved("");
              pick([...groups, g]);
              search.current?.focus();
            }}
          />
          {groups.length > 0 && <PickedChips groups={groups} onRemove={removeAt} onShowAll={() => setAll(true)} focusAfter={focusAfter} onFocused={() => setFocusAfter(null)} />}
          <button type="submit" className="btn pri">
            Create user
          </button>
        </form>
        {ask && (
          <AskCallout
            title={`Create ${name.trim()} as an Administrator?`}
            body="They can open Admin with their own name and token, and manage every person, group, reporter and setting there."
            button="Create Administrator"
            onYes={() => void create()}
            onNo={() => {
              setAsk(false);
              nameField.current?.focus();
            }}
          />
        )}
        {err && (
          <div className="err" role="alert">
            {err}
          </div>
        )}
      </Panel>
      {all && (
        <PickedDialog
          groups={groups}
          onClose={closeAll}
          onRemove={(id) => {
            const gone = groups.find((g) => g.id === id)!;
            status(gone, groups.length - 1);
            pick(groups.filter((g) => g.id !== id));
          }}
        />
      )}
    </Section>
  );
}
