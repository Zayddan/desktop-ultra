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
import { locale, t } from "../i18n";

const dayFmt = new Intl.DateTimeFormat(locale(), { dateStyle: "medium", timeZone: "UTC" });

type Tab = "users" | "groups";
type SheetKind = null | "new-user" | "new-group" | "password" | "edit" | "delete-user";

const shellName = (s: string) => (s.endsWith("nologin") || s === "/bin/false" ? t("users.noShell") : s.split("/").pop() ?? s);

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

  // The whole list is sent: it's made from the groups as they are now, or one
  // given in a terminal since this window opened would be taken away.
  function setGroups(u: SysUser, edit: (groups: string[]) => string[], done: string) {
    return change(async () => {
      const now = (await api.accounts()).users.find((x) => x.name === u.name) ?? u;
      await api.changeUser(u.name, { groups: edit(now.groups) });
    }, done);
  }

  function setMembers(g: SysGroup, edit: (members: string[]) => string[], done: string) {
    return change(async () => {
      const now = (await api.accounts()).groups.find((x) => x.name === g.name) ?? g;
      await api.setGroupMembers(g.name, edit(now.members));
    }, done);
  }

  const without = (name: string) => (l: string[]) => l.filter((x) => x !== name);
  const including = (name: string) => (l: string[]) => [...without(name)(l), name];

  async function toggleAdmin(u: SysUser) {
    const g = data()?.adminGroup;
    if (!g) return;
    if (u.groups.includes(g)) {
      const ok = await confirmAction(
        t("users.unadminTitle", { name: u.name }),
        t("users.unadminText", { name: u.name }),
        t("common.remove"),
        true
      );
      if (ok) setGroups(u, without(g), t("users.unadminDone", { name: u.name }));
    } else {
      const ok = await confirmAction(
        t("users.adminTitle", { name: u.name }),
        t("users.adminText", { name: u.name }),
        t("users.makeAdmin")
      );
      if (ok) setGroups(u, including(g), t("users.adminDone", { name: u.name }));
    }
  }

  async function toggleDisabled(u: SysUser) {
    const disabled = !!u.shadow?.disabled;
    if (!disabled) {
      const ok = await confirmAction(
        t("users.disableTitle", { name: u.name }),
        t("users.disableText"),
        t("users.disable"),
        true
      );
      if (!ok) return;
    }
    changeUser(u, { disabled: !disabled }, disabled ? t("users.enabledDone", { name: u.name }) : t("users.disabledDone", { name: u.name }));
  }

  async function removeFromGroup(g: SysGroup, member: string) {
    const ok = await confirmAction(t("users.removeMemberTitle", { member, group: g.name }), "", t("common.remove"), true);
    if (ok) setMembers(g, without(member), t("users.memberRemoved", { member, group: g.name }));
  }

  async function deleteGroup(g: SysGroup) {
    const ok = await confirmAction(t("users.deleteGroupTitle", { name: g.name }), t("users.deleteGroupText"), t("common.delete"), true);
    if (ok && (await change(() => api.deleteGroup(g.name), t("users.groupDeleted", { name: g.name })))) setSelGroup(null);
  }

  function userMenu(e: MouseEvent, u: SysUser) {
    setSelUser(u.name);
    openMenu(e, [
      { label: t("users.edit"), action: () => setSheet("edit") },
      { label: t("users.changePw"), action: () => setSheet("password") },
      "separator",
      { label: u.shadow?.disabled ? t("users.enable") : t("users.disable"), disabled: isMe(u) || u.uid === 0, action: () => toggleDisabled(u) },
      { label: t("users.deleteEllipsis"), disabled: isMe(u) || u.system, action: () => setSheet("delete-user") },
    ]);
  }

  let search: HTMLInputElement | undefined;
  useMenus(() => props.win, () => {
    const u = tab() === "users" ? user() : null;
    const g = tab() === "groups" ? group() : null;
    const admin = data()?.adminGroup;
    return [
      {
        label: t("menus.file"),
        items: () => [
          { label: t("users.newUserEllipsis"), action: () => (setTab("users"), setSheet("new-user")) },
          { label: t("users.newGroupEllipsis"), action: () => (setTab("groups"), setSheet("new-group")) },
        ],
      },
      editMenu(() => search?.focus()),
      {
        label: t("menus.view"),
        items: () => [
          { label: t("users.users"), checked: tab() === "users", action: () => setTab("users") },
          { label: t("users.groups"), checked: tab() === "groups", action: () => setTab("groups") },
          "separator",
          { label: t("users.showSystem"), checked: showSystem(), action: () => setShowSystem((v) => !v) },
          { label: t("files.refresh"), action: load },
        ],
      },
      tab() === "users"
        ? {
            label: t("activity.user"),
            items: () => [
              { label: t("users.edit"), disabled: !u || busy(), action: () => setSheet("edit") },
              { label: t("users.changePw"), disabled: !u || busy(), action: () => setSheet("password") },
              { label: u?.admin ? t("users.removeAdmin") : t("users.makeAdminEllipsis"), disabled: !u || !admin || u.uid === 0 || (isMe(u) && u.admin) || busy(), action: () => u && toggleAdmin(u) },
              "separator",
              { label: u?.shadow?.disabled ? t("users.enable") : t("users.disableEllipsis"), disabled: !u || isMe(u) || u.uid === 0 || busy(), action: () => u && toggleDisabled(u) },
              { label: t("users.deleteEllipsis"), danger: true, disabled: !u || isMe(u) || u.system || busy(), action: () => setSheet("delete-user") },
            ],
          }
        : {
            label: t("users.group"),
            items: () => [
              { label: t("users.deleteEllipsis"), danger: true, disabled: !g || g.system || g.primary.length > 0 || busy(), action: () => g && deleteGroup(g) },
            ],
          },
    ];
  });

  const passwordLabel = (u: SysUser) => {
    const s = u.shadow;
    if (!s) return "—";
    if (s.password === "set") return s.lastChanged ? t("users.pwSetChanged", { date: dayFmt.format(Date.parse(s.lastChanged)) }) : t("users.pwSet");
    if (s.password === "none") return t("users.pwNone");
    return t("users.pwLocked");
  };

  return (
    <div class="services users">
      <Sidebar
        app="users"
        class="svc-side"
        top={
          <>
          <div class="segmented segmented-text">
            <button class={{ on: tab() === "users" }} aria-pressed={tab() === "users" ? "true" : "false"} onClick={() => setTab("users")}>{t("users.users")}</button>
            <button class={{ on: tab() === "groups" }} aria-pressed={tab() === "groups" ? "true" : "false"} onClick={() => setTab("groups")}>{t("users.groups")}</button>
          </div>
          <label class="search-field svc-search">
            <IconSearch size={13} />
            <input
              ref={search}
              data-bwignore="true"
              data-1p-ignore="true"
              data-lpignore="true"
              placeholder={tab() === "users" ? t("users.searchUsers") : t("users.searchGroups")}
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
              <input type="checkbox" checked={showSystem()} onChange={(e) => setShowSystem(e.currentTarget.checked)} /> {t("users.systemAccounts")}
            </label>
            <button class="btn btn-small" onClick={() => setSheet(tab() === "users" ? "new-user" : "new-group")}>
              <IconPlus size={12} /> {tab() === "users" ? t("users.newUserEllipsis") : t("users.newGroupEllipsis")}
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
                        {g().members.length + g().primary.length === 0 ? t("users.noMembers") : [...g().primary, ...g().members].join(", ")}
                      </span>
                    </span>
                    <Show when={g().name === data()?.adminGroup}>
                      <span class="badge">{t("users.adminBadge")}</span>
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
                      {isMe(u()) ? " · " + t("users.you") : ""}
                    </span>
                  </span>
                  <Show when={u().admin}>
                    <span class="badge">{t("users.adminBadge")}</span>
                  </Show>
                  <Show when={u().shadow?.disabled}>
                    <span class="badge">{t("users.disabledBadge")}</span>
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
                <div class="placeholder">{t("users.selectUser")}</div>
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
                      {u().system ? " · " + t("users.systemAccount") : ""}
                      {isMe(u()) ? " · " + t("users.you") : ""}
                    </>
                  }
                >
                  <Show when={u().shadow?.disabled}>
                    <span class="pill err">
                      <span class="dot err" /> {t("users.disabledPill")}
                    </span>
                  </Show>
                  <button class="btn btn-small" disabled={busy()} onClick={() => setSheet("edit")}>
                    {t("users.edit")}
                  </button>
                  <button class="btn btn-small" disabled={busy()} onClick={() => setSheet("password")}>
                    {t("users.changePw")}
                  </button>
                  <button
                    class="icon-btn"
                    title={t("users.more")}
                    disabled={busy()}
                    onClick={(e) =>
                      openMenu(e, [
                        { label: u().shadow?.disabled ? t("users.enable") : t("users.disable"), disabled: isMe(u()) || u().uid === 0, action: () => toggleDisabled(u()) },
                        "separator",
                        { label: t("users.deleteEllipsis"), disabled: isMe(u()) || u().system, action: () => setSheet("delete-user") },
                      ])
                    }
                  >
                    ⋯
                  </button>
                </Toolbar>
                <Show when={!adminUnlocked()}>
                  <p class="svc-note muted">{t("users.adminNote")}</p>
                </Show>

                <div class="acct-body">
                  <Show when={data()?.adminGroup && u().uid !== 0}>
                    <div class="acct-admin">
                      <div>
                        <strong>{t("users.administrator")}</strong>
                        <p class="muted">{t("users.canSudo", { group: data()?.adminGroup ?? "" })}</p>
                      </div>
                      <Switch
                        on={u().admin}
                        label={t("users.administrator")}
                        disabled={busy() || (isMe(u()) && u().admin)}
                        onChange={() => toggleAdmin(u())}
                      />
                    </div>
                  </Show>

                  <dl class="kv acct-kv">
                    <dt>{t("users.uid")}</dt>
                    <dd>{u().uid}</dd>
                    <dt>{t("users.primaryGroup")}</dt>
                    <dd>{u().group}</dd>
                    <dt>{t("users.home")}</dt>
                    <dd title={u().home}>{u().home}</dd>
                    <dt>{t("users.shell")}</dt>
                    <dd title={u().shell}>{shellName(u().shell)}</dd>
                    <dt>{t("users.password")}</dt>
                    <dd>
                      <Show when={u().shadow} fallback={<span class="muted">{t("users.unlockToSee")}</span>}>
                        <span>{passwordLabel(u())}</span>
                      </Show>
                    </dd>
                  </dl>

                  <div class="acct-section">
                    <div class="acct-section-head">
                      <span>{t("users.groups")}</span>
                      <AddToGroup user={u()} />
                    </div>
                    <div class="chips">
                      <span class="chip primary" title={t("users.primaryGroup")}>
                        {u().group}
                      </span>
                      <For each={u().groups} keyed={(g) => g}>
                        {(g) => (
                          <span class="chip">
                            {g()}
                            <button
                              class="chip-x"
                              title={t("users.removeFromGroup", { group: g() })}
                              disabled={busy() || (isMe(u()) && g() === data()?.adminGroup)}
                              onClick={async () => {
                                const ok = await confirmAction(t("users.removeUserFromTitle", { member: u().name, group: g() }), "", t("common.remove"), true);
                                if (ok) setGroups(u(), without(g()), t("users.userRemovedFrom", { member: u().name, group: g() }));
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
        aria-label={t("users.addGroup")}
        disabled={busy()}
        value=""
        onChange={(e) => {
          const g = e.currentTarget.value;
          e.currentTarget.value = "";
          if (g) setGroups(p.user, including(g), t("users.addedTo", { member: p.user.name, group: g }));
        }}
      >
        <option value="">{t("users.addToGroup")}</option>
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
            <div class="placeholder">{t("users.selectGroup")}</div>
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
                  {t("users.groupId", { gid: g().gid })}
                  {g().system ? " · " + t("users.systemGroup") : ""}
                </>
              }
            >
              <button class="btn btn-small btn-danger" disabled={busy() || g().system || g().primary.length > 0} title={g().primary.length ? t("users.isPrimary") : ""} onClick={() => deleteGroup(g())}>
                {t("users.deleteEllipsis")}
              </button>
            </Toolbar>
            <Show when={g().name === data()?.adminGroup}>
              <div class="banner">
                <IconWarning size={15} />
                <span>{t("users.adminsText")}</span>
              </div>
            </Show>
            <div class="acct-body">
              <div class="acct-section">
                <div class="acct-section-head">
                  <span>{t("users.members")}</span>
                  <select
                    class="select select-small"
                    aria-label={t("users.members")}
                    disabled={busy()}
                    value=""
                    onChange={(e) => {
                      const m = e.currentTarget.value;
                      e.currentTarget.value = "";
                      if (m) setMembers(g(), including(m), t("users.memberAdded", { member: m, group: g().name }));
                    }}
                  >
                    <option value="">{t("users.addMember")}</option>
                    <For each={(data()?.users ?? []).filter((u) => !g().members.includes(u.name) && !g().primary.includes(u.name) && (!u.system || showSystem()))} keyed={(u) => u.name}>
                      {(u) => <option value={u().name}>{u().name}</option>}
                    </For>
                  </select>
                </div>
                <div class="chips">
                  <For each={g().primary} keyed={(m) => m}>
                    {(m) => (
                      <span class="chip primary" title={t("users.primaryOf")}>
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
                          title={t("users.removeMember", { name: m() })}
                          disabled={busy() || (m() === data()?.me && g().name === data()?.adminGroup)}
                          onClick={() => removeFromGroup(g(), m())}
                        >
                          ×
                        </button>
                      </span>
                    )}
                  </For>
                  <Show when={!g().members.length && !g().primary.length}>
                    <span class="muted">{t("users.noMembers")}</span>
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
      if (pw() !== pw2()) return setErr(t("users.pwMismatch"));
      setErr("");
      const ok = await change(
        () => api.createUser({ name: name(), fullName: full().trim(), shell: shell(), password: pw(), admin: admin() }),
        t("users.userCreated", { name: name() })
      );
      if (ok) {
        setSheet(null);
        setTab("users");
        setSelUser(name());
      }
    }
    return (
      <Sheet title={t("users.newUser")} confirm={busy() ? t("users.creating") : t("users.createUser")} busy={busy()} disabled={!valid()} error={err()} onCancel={() => setSheet(null)} onSubmit={submit}>
        <Field label={t("users.fullName")}>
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
        <Field label={t("users.userName")} hint={t("users.userNameHint")}>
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
          <Field label={t("users.password")}>
            <TextInput type="password" value={pw()} autocomplete="new-password" onInput={setPw} />
          </Field>
          <Field label={t("users.confirm")}>
            <TextInput type="password" value={pw2()} autocomplete="new-password" onInput={setPw2} />
          </Field>
        </div>
        <p class="field-hint">{t("users.pwEmptyHint")}</p>
        <Field label={t("users.shell")}>
          <select class="select" value={shell()} onChange={(e) => setShell(e.currentTarget.value)}>
            <For each={data()?.shells ?? []} keyed={(s) => s}>
              {(s) => <option value={s()}>{s()}</option>}
            </For>
          </select>
        </Field>
        <Show when={data()?.adminGroup}>
          <div class="field-switch">
            <div>
              <span>{t("users.administrator")}</span>
              <small>{t("users.memberOfAdmin", { group: data()?.adminGroup ?? "" })}</small>
            </div>
            <Switch on={admin()} onChange={setAdmin} label={t("users.administrator")} />
          </div>
        </Show>
      </Sheet>
    );
  }

  function NewGroupSheet() {
    const [name, setName] = createSignal("");
    const valid = () => /^[a-z_][a-z0-9_-]{0,31}$/.test(name());
    async function submit() {
      if (await change(() => api.createGroup(name()), t("users.groupCreated", { name: name() }))) {
        setSheet(null);
        setTab("groups");
        setSelGroup(name());
      }
    }
    return (
      <Sheet title={t("users.newGroup")} confirm={busy() ? t("users.creating") : t("users.createGroup")} busy={busy()} disabled={!valid()} onCancel={() => setSheet(null)} onSubmit={submit}>
        <Field label={t("users.groupName")} hint={t("users.groupNameHint")}>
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
      if (pw() !== pw2()) return setErr(t("users.pwMismatch"));
      if (await changeUser(p.user, { password: pw() }, t("users.pwChanged", { name: p.user.name }))) setSheet(null);
    }
    return (
      <Sheet
        title={t("users.pwTitle", { name: p.user.name })}
        confirm={busy() ? t("users.changing") : t("users.changePwButton")}
        busy={busy()}
        disabled={!pw()}
        error={err()}
        onCancel={() => setSheet(null)}
        onSubmit={submit}
      >
        <Field label={t("users.newPw")}>
          <TextInput type="password" value={pw()} autofocus autocomplete="new-password" onInput={setPw} />
        </Field>
        <Field label={t("users.confirm")}>
          <TextInput type="password" value={pw2()} autocomplete="new-password" onInput={setPw2} />
        </Field>
        <p class="field-hint">{t("users.pwNote")}</p>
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
      if (await changeUser(p.user, c, t("users.updated", { name: p.user.name }))) setSheet(null);
    }
    return (
      <Sheet title={t("users.editTitle", { name: p.user.name })} confirm={busy() ? t("editor.saving") : t("common.save")} busy={busy()} onCancel={() => setSheet(null)} onSubmit={submit}>
        <Field label={t("users.fullName")}>
          <TextInput value={full()} autofocus onInput={setFull} />
        </Field>
        <Field label={t("users.shell")} hint={shell().endsWith("nologin") ? t("users.noShellNote") : undefined}>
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
      if (await change(() => api.deleteUser(p.user.name, removeHome()), t("users.userDeleted", { name: p.user.name }))) {
        setSheet(null);
        setSelUser(null);
      }
    }
    return (
      <Sheet title={t("users.deleteTitle", { name: p.user.name })} confirm={busy() ? t("users.deleting") : t("users.deleteUser")} danger busy={busy()} onCancel={() => setSheet(null)} onSubmit={submit}>
        <p class="sheet-text">{t("users.deleteText")}</p>
        <div class="field-switch">
          <div>
            <span>{t("users.alsoHome")}</span>
            <small>{t("users.homeNote", { home: p.user.home })}</small>
          </div>
          <Switch on={removeHome()} onChange={setRemoveHome} label={t("users.deleteHome")} />
        </div>
      </Sheet>
    );
  }
}

