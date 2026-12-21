// Users & Groups: Linux accounts. Reading needs nothing; changes ask for
// administrative access (useradd, usermod, gpasswd… run by the admin helper).
import { createMemo, createSignal, For, onSettled, Show, untrack } from "solid-js";
import { api, type Accounts, type SysGroup, type SysUser, type UserChange } from "../api";
import { adminUnlocked, withAdmin } from "../admin";
import { Field, Sheet, Switch, TextInput, errText } from "../ui/form";
import { IconGroup, IconPlus, IconSearch, IconWarning } from "../ui/icons";
import { confirmAction, openMenu, toast, toastError } from "../ui/overlays";
import type { WinState } from "../wm/store";
import { Sidebar, Toolbar } from "../ui/frame";
import { editMenu, useMenus } from "../wm/menus";

type Tab = "users" | "groups";
type SheetKind = null | "new-user" | "new-group" | "password" | "edit" | "delete-user";

const shellName = (s: string) => (s.endsWith("nologin") || s === "/bin/false" ? "No shell (no sign-in)" : s.split("/").pop() ?? s);

function initials(u: SysUser) {
  const src = u.fullName || u.name;
  const parts = src.split(/[\s._-]+/).filter(Boolean);
  return ((parts[0]?.[0] ?? "") + (parts[1]?.[0] ?? "")).toUpperCase() || "?";
}

export default function Users(props: { win: WinState }) {
  const [data, setData] = createSignal<Accounts | null>(null);
  const [error, setError] = createSignal("");
  const [tab, setTab] = createSignal<Tab>("users");
  const [query, setQuery] = createSignal("");
  const [showSystem, setShowSystem] = createSignal(false);
  const [selUser, setSelUser] = createSignal<string | null>(null);
  const [selGroup, setSelGroup] = createSignal<string | null>(null);
  const [sheet, setSheet] = createSignal<SheetKind>(null);
  const [busy, setBusy] = createSignal(false);

  async function load() {
    try {
      const d = await api.accounts();
      setData(d);
      setError("");
      if (!selUser()) setSelUser(d.users.find((u) => u.name === d.me)?.name ?? d.users.find((u) => !u.system)?.name ?? null);
    } catch (e) {
      setError(errText(e));
    }
  }

  onSettled(() => {
    load();
    // shadow info appears once administrative access is unlocked
    let was = adminUnlocked();
    const t = setInterval(() => {
      if (adminUnlocked() !== was) {
        was = adminUnlocked();
        load();
      }
    }, 1000);
    return () => clearInterval(t);
  });

  const q = () => query().trim().toLowerCase();
  const users = createMemo(() =>
    (data()?.users ?? []).filter(
      (u) => (showSystem() || !u.system || u.name === selUser()) && (!q() || u.name.includes(q()) || u.fullName.toLowerCase().includes(q()))
    )
  );
  const groups = createMemo(() =>
    (data()?.groups ?? []).filter((g) => (showSystem() || !g.system || g.name === data()?.adminGroup) && (!q() || g.name.includes(q())))
  );
  const user = createMemo(() => data()?.users.find((u) => u.name === selUser()) ?? null);
  const group = createMemo(() => data()?.groups.find((g) => g.name === selGroup()) ?? null);
  const isMe = (u: SysUser) => u.name === data()?.me;

  /** run a change with administrative access, then reload */
  async function change(fn: () => Promise<unknown>, done: string) {
    setBusy(true);
    try {
      const ok = await withAdmin(async () => {
        await fn();
        return true;
      });
      if (ok) {
        toast(done);
        await load();
      }
      return !!ok;
    } catch (e) {
      toastError(e);
      return false;
    } finally {
      setBusy(false);
    }
  }

  const changeUser = (u: SysUser, c: UserChange, done: string) => change(() => api.changeUser(u.name, c), done);

  function setGroups(u: SysUser, groups: string[], done: string) {
    return changeUser(u, { groups }, done);
  }

  async function toggleAdmin(u: SysUser) {
    const g = data()?.adminGroup;
    if (!g) return;
    if (u.groups.includes(g)) {
      const ok = await confirmAction(
        `Remove administrator rights from ${u.name}?`,
        `${u.name} will no longer be able to use sudo or administrative access.`,
        "Remove",
        true
      );
      if (ok) setGroups(u, u.groups.filter((x) => x !== g), `${u.name} is no longer an administrator`);
    } else {
      const ok = await confirmAction(
        `Make ${u.name} an administrator?`,
        `${u.name} will be able to run any command as root with sudo, and to change everything on this server.`,
        "Make Administrator"
      );
      if (ok) setGroups(u, [...u.groups, g], `${u.name} is now an administrator`);
    }
  }

  async function toggleDisabled(u: SysUser) {
    const disabled = !!u.shadow?.disabled;
    if (!disabled) {
      const ok = await confirmAction(
        `Disable ${u.name}?`,
        "Every sign-in is refused, passwords and SSH keys alike. Running sessions are not closed. Files are kept.",
        "Disable",
        true
      );
      if (!ok) return;
    }
    changeUser(u, { disabled: !disabled }, disabled ? `${u.name} can sign in again` : `${u.name} is disabled`);
  }

  async function removeFromGroup(g: SysGroup, member: string) {
    const ok = await confirmAction(`Remove ${member} from ${g.name}?`, "", "Remove", true);
    if (ok) change(() => api.setGroupMembers(g.name, g.members.filter((m) => m !== member)), `${member} removed from ${g.name}`);
  }

  async function deleteGroup(g: SysGroup) {
    const ok = await confirmAction(`Delete the group ${g.name}?`, "Its members keep their accounts. Files owned by this group keep its number (GID).", "Delete", true);
    if (ok && (await change(() => api.deleteGroup(g.name), `Group ${g.name} deleted`))) setSelGroup(null);
  }

  function userMenu(e: MouseEvent, u: SysUser) {
    setSelUser(u.name);
    openMenu(e, [
      { label: "Edit…", action: () => setSheet("edit") },
      { label: "Change Password…", action: () => setSheet("password") },
      "separator",
      { label: u.shadow?.disabled ? "Enable" : "Disable", disabled: isMe(u) || u.uid === 0, action: () => toggleDisabled(u) },
      { label: "Delete…", disabled: isMe(u) || u.system, action: () => setSheet("delete-user") },
    ]);
  }

  let search: HTMLInputElement | undefined;
  useMenus(() => props.win, () => {
    const u = tab() === "users" ? user() : null;
    const g = tab() === "groups" ? group() : null;
    const admin = data()?.adminGroup;
    return [
      {
        label: "File",
        items: () => [
          { label: "New User…", action: () => (setTab("users"), setSheet("new-user")) },
          { label: "New Group…", action: () => (setTab("groups"), setSheet("new-group")) },
        ],
      },
      editMenu(() => search?.focus()),
      {
        label: "View",
        items: () => [
          { label: "Users", checked: tab() === "users", action: () => setTab("users") },
          { label: "Groups", checked: tab() === "groups", action: () => setTab("groups") },
          "separator",
          { label: "Show System Accounts", checked: showSystem(), action: () => setShowSystem((v) => !v) },
          { label: "Refresh", action: load },
        ],
      },
      tab() === "users"
        ? {
            label: "User",
            items: () => [
              { label: "Edit…", disabled: !u || busy(), action: () => setSheet("edit") },
              { label: "Change Password…", disabled: !u || busy(), action: () => setSheet("password") },
              { label: u?.admin ? "Remove Administrator Rights…" : "Make Administrator…", disabled: !u || !admin || u.uid === 0 || (isMe(u) && u.admin) || busy(), action: () => u && toggleAdmin(u) },
              "separator",
              { label: u?.shadow?.disabled ? "Enable" : "Disable…", disabled: !u || isMe(u) || u.uid === 0 || busy(), action: () => u && toggleDisabled(u) },
              { label: "Delete…", danger: true, disabled: !u || isMe(u) || u.system || busy(), action: () => setSheet("delete-user") },
            ],
          }
        : {
            label: "Group",
            items: () => [
              { label: "Delete…", danger: true, disabled: !g || g.system || g.primary.length > 0 || busy(), action: () => g && deleteGroup(g) },
            ],
          },
    ];
  });

  const passwordLabel = (u: SysUser) => {
    const s = u.shadow;
    if (!s) return "—";
    if (s.password === "set") return s.lastChanged ? `Set (changed ${s.lastChanged})` : "Set";
    if (s.password === "none") return "None (SSH keys or sign-in links only)";
    return "Locked (SSH keys or sign-in links only)";
  };

  return (
    <div class="services users">
      <Sidebar
        app="users"
        class="svc-side"
        top={
          <>
          <div class="segmented segmented-text">
            <button class={{ on: tab() === "users" }} onClick={() => setTab("users")}>Users</button>
            <button class={{ on: tab() === "groups" }} onClick={() => setTab("groups")}>Groups</button>
          </div>
          <label class="search-field svc-search">
            <IconSearch size={13} />
            <input
              ref={search}
              data-bwignore="true"
              data-1p-ignore="true"
              data-lpignore="true"
              placeholder={tab() === "users" ? "Search users" : "Search groups"}
              value={query()}
              onInput={(e) => setQuery(e.currentTarget.value)}
              spellcheck={false}
            />
          </label>
          </>
        }
        foot={
          <>
            <label class="acct-check">
              <input type="checkbox" checked={showSystem()} onChange={(e) => setShowSystem(e.currentTarget.checked)} /> System accounts
            </label>
            <button class="btn btn-small" onClick={() => setSheet(tab() === "users" ? "new-user" : "new-group")}>
              <IconPlus size={12} /> {tab() === "users" ? "New User" : "New Group"}
            </button>
          </>
        }
      >
        <div class="svc-list">
          <Show when={error()}>
            <div class="placeholder">{error()}</div>
          </Show>
          <Show
            when={tab() === "users"}
            fallback={
              <For each={groups()} keyed={(g) => g.name}>
                {(g) => (
                  <button class={["svc-row", { selected: selGroup() === g().name }]} onClick={() => setSelGroup(g().name)}>
                    <span class="acct-avatar small group">
                      <IconGroup size={14} />
                    </span>
                    <span class="svc-text">
                      <span class="svc-name">{g().name}</span>
                      <span class="svc-desc">
                        {g().members.length + g().primary.length === 0 ? "No members" : [...g().primary, ...g().members].join(", ")}
                      </span>
                    </span>
                    <Show when={g().name === data()?.adminGroup}>
                      <span class="badge">admin</span>
                    </Show>
                  </button>
                )}
              </For>
            }
          >
            <For each={users()} keyed={(u) => u.name}>
              {(u) => (
                <button
                  class={["svc-row", { selected: selUser() === u().name }]}
                  onClick={() => setSelUser(u().name)}
                  onContextMenu={(e) => userMenu(e, u())}
                >
                  <span class={["acct-avatar small", { off: !!u().shadow?.disabled, sys: u().system }]}>{initials(u())}</span>
                  <span class="svc-text">
                    <span class="svc-name">{u().fullName || u().name}</span>
                    <span class="svc-desc">
                      {u().name}
                      {isMe(u()) ? " · you" : ""}
                    </span>
                  </span>
                  <Show when={u().admin}>
                    <span class="badge">admin</span>
                  </Show>
                  <Show when={u().shadow?.disabled}>
                    <span class="badge">disabled</span>
                  </Show>
                </button>
              )}
            </For>
          </Show>
        </div>
      </Sidebar>

      <section class="svc-main acct-main app-main">
        <Show when={tab() === "users"} fallback={<GroupPane />}>
          <Show
            when={user()}
            fallback={
              <>
                <Toolbar title="" />
                <div class="placeholder">Select a user.</div>
              </>
            }
          >
            {(u) => (
              <>
                <Toolbar
                  icon={<span class={["acct-avatar small", { off: !!u().shadow?.disabled, sys: u().system }]}>{initials(u())}</span>}
                  title={u().fullName || u().name}
                  subtitle={
                    <>
                      {u().name}
                      {u().system ? " · system account" : ""}
                      {isMe(u()) ? " · you" : ""}
                    </>
                  }
                >
                  <Show when={u().shadow?.disabled}>
                    <span class="pill err">
                      <span class="dot err" /> Disabled
                    </span>
                  </Show>
                  <button class="btn btn-small" disabled={busy()} onClick={() => setSheet("edit")}>
                    Edit…
                  </button>
                  <button class="btn btn-small" disabled={busy()} onClick={() => setSheet("password")}>
                    Change Password…
                  </button>
                  <button
                    class="icon-btn"
                    title="More"
                    disabled={busy()}
                    onClick={(e) =>
                      openMenu(e, [
                        { label: u().shadow?.disabled ? "Enable" : "Disable", disabled: isMe(u()) || u().uid === 0, action: () => toggleDisabled(u()) },
                        "separator",
                        { label: "Delete…", disabled: isMe(u()) || u().system, action: () => setSheet("delete-user") },
                      ])
                    }
                  >
                    ⋯
                  </button>
                </Toolbar>
                <Show when={!adminUnlocked()}>
                  <p class="svc-note muted">Changes ask for administrative access.</p>
                </Show>

                <div class="acct-body">
                  <Show when={data()?.adminGroup && u().uid !== 0}>
                    <div class="acct-admin">
                      <div>
                        <strong>Administrator</strong>
                        <p class="muted">Can use sudo and administrative access (member of {data()?.adminGroup}).</p>
                      </div>
                      <Switch
                        on={u().admin}
                        label="Administrator"
                        disabled={busy() || (isMe(u()) && u().admin)}
                        onChange={() => toggleAdmin(u())}
                      />
                    </div>
                  </Show>

                  <dl class="kv acct-kv">
                    <dt>User ID</dt>
                    <dd>{u().uid}</dd>
                    <dt>Primary group</dt>
                    <dd>{u().group}</dd>
                    <dt>Home</dt>
                    <dd title={u().home}>{u().home}</dd>
                    <dt>Shell</dt>
                    <dd title={u().shell}>{shellName(u().shell)}</dd>
                    <dt>Password</dt>
                    <dd>
                      <Show when={u().shadow} fallback={<span class="muted">Unlock administrative access to see it</span>}>
                        <span>{passwordLabel(u())}</span>
                      </Show>
                    </dd>
                  </dl>

                  <div class="acct-section">
                    <div class="acct-section-head">
                      <span>Groups</span>
                      <AddToGroup user={u()} />
                    </div>
                    <div class="chips">
                      <span class="chip primary" title="Primary group">
                        {u().group}
                      </span>
                      <For each={u().groups} keyed={(g) => g}>
                        {(g) => (
                          <span class="chip">
                            {g()}
                            <button
                              class="chip-x"
                              title={`Remove from ${g()}`}
                              disabled={busy() || (isMe(u()) && g() === data()?.adminGroup)}
                              onClick={async () => {
                                const ok = await confirmAction(`Remove ${u().name} from ${g()}?`, "", "Remove", true);
                                if (ok) setGroups(u(), u().groups.filter((x) => x !== g()), `${u().name} removed from ${g()}`);
                              }}
                            >
                              ×
                            </button>
                          </span>
                        )}
                      </For>
                    </div>
                  </div>
                </div>
              </>
            )}
          </Show>
        </Show>
      </section>

      <Show when={sheet() === "new-user"}>
        <NewUserSheet />
      </Show>
      <Show when={sheet() === "new-group"}>
        <NewGroupSheet />
      </Show>
      <Show when={sheet() === "password" && user()}>
        <PasswordSheet user={user()!} />
      </Show>
      <Show when={sheet() === "edit" && user()}>
        <EditSheet user={user()!} />
      </Show>
      <Show when={sheet() === "delete-user" && user()}>
        <DeleteSheet user={user()!} />
      </Show>
    </div>
  );

  // ---------- pieces (closures over the state above) ----------

  function AddToGroup(p: { user: SysUser }) {
    const options = () =>
      (data()?.groups ?? []).filter((g) => g.name !== p.user.group && !p.user.groups.includes(g.name) && (!g.system || showSystem() || g.name === data()?.adminGroup));
    return (
      <select
        class="select select-small"
        disabled={busy()}
        value=""
        onChange={(e) => {
          const g = e.currentTarget.value;
          e.currentTarget.value = "";
          if (g) setGroups(p.user, [...p.user.groups, g], `${p.user.name} added to ${g}`);
        }}
      >
        <option value="">Add to group…</option>
        <For each={options()} keyed={(g) => g.name}>
          {(g) => <option value={g().name}>{g().name}</option>}
        </For>
      </select>
    );
  }

  function GroupPane() {
    return (
      <Show
        when={group()}
        fallback={
          <>
            <Toolbar title="" />
            <div class="placeholder">Select a group.</div>
          </>
        }
      >
        {(g) => (
          <>
            <Toolbar
              icon={
                <span class="acct-avatar small group">
                  <IconGroup size={14} />
                </span>
              }
              title={g().name}
              subtitle={
                <>
                  Group ID {g().gid}
                  {g().system ? " · system group" : ""}
                </>
              }
            >
              <button class="btn btn-small btn-danger" disabled={busy() || g().system || g().primary.length > 0} title={g().primary.length ? "It is the primary group of a user" : ""} onClick={() => deleteGroup(g())}>
                Delete…
              </button>
            </Toolbar>
            <Show when={g().name === data()?.adminGroup}>
              <div class="banner">
                <IconWarning size={15} />
                <span>Members of this group are administrators: they can run any command as root with sudo.</span>
              </div>
            </Show>
            <div class="acct-body">
              <div class="acct-section">
                <div class="acct-section-head">
                  <span>Members</span>
                  <select
                    class="select select-small"
                    disabled={busy()}
                    value=""
                    onChange={(e) => {
                      const m = e.currentTarget.value;
                      e.currentTarget.value = "";
                      if (m) change(() => api.setGroupMembers(g().name, [...g().members, m]), `${m} added to ${g().name}`);
                    }}
                  >
                    <option value="">Add member…</option>
                    <For each={(data()?.users ?? []).filter((u) => !g().members.includes(u.name) && !g().primary.includes(u.name) && (!u.system || showSystem()))} keyed={(u) => u.name}>
                      {(u) => <option value={u().name}>{u().name}</option>}
                    </For>
                  </select>
                </div>
                <div class="chips">
                  <For each={g().primary} keyed={(m) => m}>
                    {(m) => (
                      <span class="chip primary" title="Primary group of this user">
                        {m()}
                      </span>
                    )}
                  </For>
                  <For each={g().members} keyed={(m) => m}>
                    {(m) => (
                      <span class="chip">
                        {m()}
                        <button
                          class="chip-x"
                          title={`Remove ${m()}`}
                          disabled={busy() || (m() === data()?.me && g().name === data()?.adminGroup)}
                          onClick={() => removeFromGroup(g(), m())}
                        >
                          ×
                        </button>
                      </span>
                    )}
                  </For>
                  <Show when={!g().members.length && !g().primary.length}>
                    <span class="muted">No members</span>
                  </Show>
                </div>
              </div>
            </div>
          </>
        )}
      </Show>
    );
  }

  function NewUserSheet() {
    const [name, setName] = createSignal("");
    const [full, setFull] = createSignal("");
    const [pw, setPw] = createSignal("");
    const [pw2, setPw2] = createSignal("");
    const [picked, setShell] = createSignal("");
    const shell = () => picked() || (data()?.shells.includes("/bin/bash") ? "/bin/bash" : (data()?.shells[0] ?? ""));
    const [admin, setAdmin] = createSignal(false);
    const [err, setErr] = createSignal("");
    // suggest a user name from the full name
    const suggest = (f: string) =>
      f
        .toLowerCase()
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .split(/\s+/)[0]
        ?.replace(/[^a-z0-9_-]/g, "")
        .slice(0, 32) ?? "";
    let nameTouched = false;
    const valid = () => /^[a-z_][a-z0-9_-]{0,31}$/.test(name());
    async function submit() {
      if (pw() !== pw2()) return setErr("The passwords don't match.");
      setErr("");
      const ok = await change(
        () => api.createUser({ name: name(), fullName: full().trim(), shell: shell(), password: pw(), admin: admin() }),
        `User ${name()} created`
      );
      if (ok) {
        setSheet(null);
        setTab("users");
        setSelUser(name());
      }
    }
    return (
      <Sheet title="New User" confirm={busy() ? "Creating…" : "Create User"} busy={busy()} disabled={!valid()} error={err()} onCancel={() => setSheet(null)} onSubmit={submit}>
        <Field label="Full name">
          <TextInput
            value={full()}
            autofocus
            placeholder="Ada Lovelace"
            onInput={(v) => {
              setFull(v);
              if (!nameTouched) setName(suggest(v));
            }}
          />
        </Field>
        <Field label="User name" hint="Lowercase letters, digits, - and _. It can't be changed later.">
          <TextInput
            value={name()}
            mono
            placeholder="ada"
            onInput={(v) => {
              nameTouched = true;
              setName(v.toLowerCase());
            }}
          />
        </Field>
        <div class="field-pair">
          <Field label="Password">
            <TextInput type="password" value={pw()} autocomplete="new-password" onInput={setPw} />
          </Field>
          <Field label="Confirm">
            <TextInput type="password" value={pw2()} autocomplete="new-password" onInput={setPw2} />
          </Field>
        </div>
        <p class="field-hint">Leave empty for an account that signs in with SSH keys or sign-in links only.</p>
        <Field label="Shell">
          <select class="select" value={shell()} onChange={(e) => setShell(e.currentTarget.value)}>
            <For each={data()?.shells ?? []} keyed={(s) => s}>
              {(s) => <option value={s()}>{s()}</option>}
            </For>
          </select>
        </Field>
        <Show when={data()?.adminGroup}>
          <div class="field-switch">
            <div>
              <span>Administrator</span>
              <small>Member of {data()?.adminGroup}: can use sudo.</small>
            </div>
            <Switch on={admin()} onChange={setAdmin} label="Administrator" />
          </div>
        </Show>
      </Sheet>
    );
  }

  function NewGroupSheet() {
    const [name, setName] = createSignal("");
    const valid = () => /^[a-z_][a-z0-9_-]{0,31}$/.test(name());
    async function submit() {
      if (await change(() => api.createGroup(name()), `Group ${name()} created`)) {
        setSheet(null);
        setTab("groups");
        setSelGroup(name());
      }
    }
    return (
      <Sheet title="New Group" confirm={busy() ? "Creating…" : "Create Group"} busy={busy()} disabled={!valid()} onCancel={() => setSheet(null)} onSubmit={submit}>
        <Field label="Group name" hint="Lowercase letters, digits, - and _.">
          <TextInput value={name()} mono autofocus placeholder="developers" onInput={(v) => setName(v.toLowerCase())} />
        </Field>
      </Sheet>
    );
  }

  function PasswordSheet(p: { user: SysUser }) {
    const [pw, setPw] = createSignal("");
    const [pw2, setPw2] = createSignal("");
    const [err, setErr] = createSignal("");
    async function submit() {
      if (pw() !== pw2()) return setErr("The passwords don't match.");
      if (await changeUser(p.user, { password: pw() }, `Password of ${p.user.name} changed`)) setSheet(null);
    }
    return (
      <Sheet
        title={`Change the password of ${p.user.name}`}
        confirm={busy() ? "Changing…" : "Change Password"}
        busy={busy()}
        disabled={!pw()}
        error={err()}
        onCancel={() => setSheet(null)}
        onSubmit={submit}
      >
        <Field label="New password">
          <TextInput type="password" value={pw()} autofocus autocomplete="new-password" onInput={setPw} />
        </Field>
        <Field label="Confirm">
          <TextInput type="password" value={pw2()} autocomplete="new-password" onInput={setPw2} />
        </Field>
        <p class="field-hint">SSH keys and passkeys keep working. sudo will ask for this password.</p>
      </Sheet>
    );
  }

  function EditSheet(p: { user: SysUser }) {
    const [full, setFull] = createSignal(untrack(() => p.user.fullName));
    const [shell, setShell] = createSignal(untrack(() => p.user.shell));
    const shells = () => {
      const l = [...(data()?.shells ?? [])];
      if (!l.includes(p.user.shell)) l.push(p.user.shell);
      if (!l.includes("/usr/sbin/nologin")) l.push("/usr/sbin/nologin");
      return l;
    };
    async function submit() {
      const c: UserChange = {};
      if (full().trim() !== p.user.fullName) c.fullName = full().trim();
      if (shell() !== p.user.shell) c.shell = shell();
      if (!Object.keys(c).length) return setSheet(null);
      if (await changeUser(p.user, c, `${p.user.name} updated`)) setSheet(null);
    }
    return (
      <Sheet title={`Edit ${p.user.name}`} confirm={busy() ? "Saving…" : "Save"} busy={busy()} onCancel={() => setSheet(null)} onSubmit={submit}>
        <Field label="Full name">
          <TextInput value={full()} autofocus onInput={setFull} />
        </Field>
        <Field label="Shell" hint={shell().endsWith("nologin") ? "This account won't be able to sign in (terminal or desktop)." : undefined}>
          <select class="select" value={shell()} disabled={p.user.uid === 0} onChange={(e) => setShell(e.currentTarget.value)}>
            <For each={shells()} keyed={(s) => s}>
              {(s) => <option value={s()}>{s()}</option>}
            </For>
          </select>
        </Field>
      </Sheet>
    );
  }

  function DeleteSheet(p: { user: SysUser }) {
    const [removeHome, setRemoveHome] = createSignal(false);
    async function submit() {
      if (await change(() => api.deleteUser(p.user.name, removeHome()), `User ${p.user.name} deleted`)) {
        setSheet(null);
        setSelUser(null);
      }
    }
    return (
      <Sheet title={`Delete ${p.user.name}?`} confirm={busy() ? "Deleting…" : "Delete User"} danger busy={busy()} onCancel={() => setSheet(null)} onSubmit={submit}>
        <p class="sheet-text">The account is removed. Its running processes must be stopped first.</p>
        <div class="field-switch">
          <div>
            <span>Also delete the home folder</span>
            <small>{p.user.home} and its mail spool. This can't be undone.</small>
          </div>
          <Switch on={removeHome()} onChange={setRemoveHome} label="Delete the home folder" />
        </div>
      </Sheet>
    );
  }
}

