// Users & Groups: Linux accounts. Reading needs nothing; changes ask for
// administrative access (useradd, usermod, gpasswd… run by the admin helper).
import { createEffect, createMemo, createSignal, For, Show, untrack } from "solid-js";
import { api, type Accounts, type SysGroup, type SysUser, type UserChange } from "../api";
import { adminUnlocked, withAdmin } from "../admin";
import { Field, Sheet, Switch, TextInput, errText } from "../ui/form";
import { rowKeys } from "../ui/focus";
import { Sidebar, SideItem, SideTitle, Toolbar } from "../ui/frame";
import { IconGroup, IconPlus, IconUser, IconWarning } from "../ui/icons";
import { confirmAction, openMenu, toast, toastError, type MenuItem } from "../ui/overlays";
import { SearchField } from "../ui/searchfield";
import { SidePane } from "../ui/sidepane";
import { provideState, type WinState } from "../wm/store";
import { editMenu, useMenus } from "../wm/menus";
import { locale, t } from "../i18n";

const dayFmt = new Intl.DateTimeFormat(locale(), { dateStyle: "medium", timeZone: "UTC" });

type View = "users" | "groups" | "systemUsers" | "systemGroups";
type SheetKind = "new-user" | "new-group" | "password" | "edit" | "delete-user";

const VIEWS: Record<View, string> = { users: t("users.users"), groups: t("users.groups"), systemUsers: t("users.systemUsers"), systemGroups: t("users.systemGroups") };

const shellName = (s: string) => (s.endsWith("nologin") || s === "/bin/false" ? t("users.noShell") : s.split("/").pop() ?? s);

function initials(u: SysUser) {
  const src = u.fullName || u.name;
  const parts = src.split(/[\s._-]+/).filter(Boolean);
  return ((parts[0]?.[0] ?? "") + (parts[1]?.[0] ?? "")).toUpperCase() || "?";
}

export default function Users(props: { win: WinState }) {
  const [data, setData] = createSignal<Accounts | null>(null);
  const [error, setError] = createSignal("");
  const restored = untrack(() => props.win.props) as { view?: string; user?: string; group?: string };
  const [view, setView] = createSignal<View>(restored.view && restored.view in VIEWS ? (restored.view as View) : "users");
  const [query, setQuery] = createSignal("");
  const [selected, setSelected] = createSignal<{ user?: string; group?: string }>({ user: restored.user, group: restored.group });
  const [sheet, setSheet] = createSignal<{ kind: SheetKind; user?: string } | null>(null);
  const [busy, setBusy] = createSignal(false);
  let search: HTMLInputElement | undefined;

  async function load() {
    try {
      setData(await api.accounts());
      setError("");
    } catch (e) {
      setError(errText(e));
    }
  }
  // the state of passwords comes and goes with administrative access
  createEffect(adminUnlocked, () => {
    load();
  });
  createEffect(
    () => props.win.id,
    (id) => provideState(id, () => ({ view: view(), ...selected() }))
  );

  const isMe = (u: SysUser) => u.name === data()?.me;
  const ofGroups = () => view() === "groups" || view() === "systemGroups";
  const userView = (u: SysUser): View => (u.system && !isMe(u) ? "systemUsers" : "users");
  const groupView = (g: SysGroup): View => (g.system && g.name !== data()?.adminGroup ? "systemGroups" : "groups");
  const usersIn = (v: View) => (data()?.users ?? []).filter((u) => userView(u) === v);
  const groupsIn = (v: View) => (data()?.groups ?? []).filter((g) => groupView(g) === v);
  const count = (v: View) => usersIn(v).length + groupsIn(v).length || undefined;

  const q = () => query().trim().toLowerCase();
  const users = createMemo(() => usersIn(view()).filter((u) => !q() || u.name.toLowerCase().includes(q()) || u.fullName.toLowerCase().includes(q())));
  const groups = createMemo(() => groupsIn(view()).filter((g) => !q() || g.name.toLowerCase().includes(q())));
  const user = createMemo(() => data()?.users.find((u) => u.name === selected().user) ?? null);
  const group = createMemo(() => data()?.groups.find((g) => g.name === selected().group) ?? null);
  const sheetUser = createMemo(() => data()?.users.find((u) => u.name === sheet()?.user) ?? null);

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
    if (ok) await change(() => api.deleteGroup(g.name), t("users.groupDeleted", { name: g.name }));
  }

  const userActions = (u: SysUser | null): MenuItem[] => {
    const none = !u || busy();
    return [
      { label: t("users.edit"), disabled: none, action: () => setSheet({ kind: "edit", user: u?.name }) },
      { label: t("users.changePw"), disabled: none, action: () => setSheet({ kind: "password", user: u?.name }) },
      { label: u?.admin ? t("users.removeAdmin") : t("users.makeAdminEllipsis"), disabled: none || !data()?.adminGroup || u?.uid === 0 || (!!u && isMe(u) && u.admin), action: () => u && toggleAdmin(u) },
      "separator",
      { label: u?.shadow?.disabled ? t("users.enable") : t("users.disableEllipsis"), disabled: none || !canDisable(u), action: () => u && toggleDisabled(u) },
      { label: t("users.deleteEllipsis"), danger: true, disabled: none || !canDelete(u), action: () => setSheet({ kind: "delete-user", user: u?.name }) },
    ];
  };
  const groupActions = (g: SysGroup | null): MenuItem[] => [
    { label: t("users.deleteEllipsis"), danger: true, disabled: !g || g.system || g.primary.length > 0 || busy(), action: () => g && deleteGroup(g) },
  ];
  const canDisable = (u: SysUser | null) => !!u && !isMe(u) && u.uid !== 0;
  const canDelete = (u: SysUser | null) => !!u && !isMe(u) && !u.system;

  useMenus(() => props.win, () => [
    {
      label: t("menus.file"),
      items: () => [
        { label: t("users.newUserEllipsis"), action: () => setSheet({ kind: "new-user" }) },
        { label: t("users.newGroupEllipsis"), action: () => setSheet({ kind: "new-group" }) },
      ],
    },
    editMenu(() => search?.focus()),
    {
      label: t("menus.view"),
      items: () => [
        ...(Object.keys(VIEWS) as View[]).map((v) => ({ label: VIEWS[v], checked: view() === v, action: () => setView(v) })),
        "separator",
        { label: t("files.refresh"), action: load },
      ],
    },
    group() || (ofGroups() && !user())
      ? { label: t("users.group"), items: () => groupActions(group()) }
      : { label: t("activity.user"), items: () => userActions(user()) },
  ]);

  const passwordLabel = (u: SysUser) => {
    const s = u.shadow;
    if (!s) return "—";
    if (s.password === "set") return s.lastChanged ? t("users.pwSetChanged", { date: dayFmt.format(Date.parse(s.lastChanged)) }) : t("users.pwSet");
    if (s.password === "none") return t("users.pwNone");
    return t("users.pwLocked");
  };

  const userItem = (v: View) => <SideItem icon={<IconUser size={16} />} label={VIEWS[v]} count={count(v)} current={view() === v} onClick={() => setView(v)} />;
  const groupItem = (v: View) => <SideItem icon={<IconGroup size={16} />} label={VIEWS[v]} count={count(v)} current={view() === v} onClick={() => setView(v)} />;

  return (
    <div class="services users">
      <Sidebar app="users">
        <SideTitle>{t("packages.onServer")}</SideTitle>
        {userItem("users")}
        {groupItem("groups")}
        <SideTitle>{t("tasks.system")}</SideTitle>
        {userItem("systemUsers")}
        {groupItem("systemGroups")}
      </Sidebar>

      <section class="app-main">
        <Toolbar title={VIEWS[view()]} subtitle={data() ? t(ofGroups() ? "users.groupCount" : "users.userCount", { count: users().length + groups().length }) : t("common.loading")}>
          <button class="btn btn-primary" onClick={() => setSheet({ kind: ofGroups() ? "new-group" : "new-user" })}>
            <IconPlus size={13} /> {ofGroups() ? t("users.newGroupEllipsis") : t("users.newUserEllipsis")}
          </button>
          <SearchField ref={(el) => (search = el)} value={query()} onInput={setQuery} placeholder={ofGroups() ? t("users.searchGroups") : t("users.searchUsers")} />
        </Toolbar>
        <div class={["ctr-split", { "has-pane": !!user() || !!group() }]}>
          <div class="ctr-list" onKeyDown={rowKeys}>
            <Show when={error()}>
              <div class="placeholder">{error()}</div>
            </Show>
            <Show when={data() && !users().length && !groups().length}>
              <div class="placeholder">{ofGroups() ? t("users.noGroup") : t("users.noUser")}</div>
            </Show>
            <Show when={users().length || groups().length}>
              <div class="upd-rows">
                <For each={users()} keyed={(u) => u.name}>
                  {(u) => (
                    <div
                      data-row
                      tabindex="0"
                      role="group"
                      aria-label={u().fullName || u().name}
                      class={["ctr-row", { selected: selected().user === u().name }]}
                      onClick={() => setSelected(selected().user === u().name ? {} : { user: u().name })}
                      onContextMenu={(e) => openMenu(e, userActions(u()))}
                    >
                      <span class={["acct-avatar small", { off: !!u().shadow?.disabled, sys: u().system }]}>{initials(u())}</span>
                      <span class="ctr-name">
                        <strong>{u().fullName || u().name}</strong>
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
                      <span class="ctr-acts" onClick={(e) => e.stopPropagation()}>
                        <button class="icon-btn" title={t("users.more")} onClick={(e) => openMenu(e, userActions(u()))}>
                          ⋯
                        </button>
                      </span>
                    </div>
                  )}
                </For>
                <For each={groups()} keyed={(g) => g.name}>
                  {(g) => (
                    <div
                      data-row
                      tabindex="0"
                      role="group"
                      aria-label={g().name}
                      class={["ctr-row", { selected: selected().group === g().name }]}
                      onClick={() => setSelected(selected().group === g().name ? {} : { group: g().name })}
                      onContextMenu={(e) => openMenu(e, groupActions(g()))}
                    >
                      <span class="acct-avatar small group">
                        <IconGroup size={14} />
                      </span>
                      <span class="ctr-name">
                        <strong>{g().name}</strong>
                        <span class="svc-desc">{[...g().primary, ...g().members].join(", ") || t("users.noMembers")}</span>
                      </span>
                      <Show when={g().name === data()?.adminGroup}>
                        <span class="badge">{t("users.adminBadge")}</span>
                      </Show>
                      <span class="ctr-acts" onClick={(e) => e.stopPropagation()}>
                        <button class="icon-btn" title={t("users.more")} onClick={(e) => openMenu(e, groupActions(g()))}>
                          ⋯
                        </button>
                      </span>
                    </div>
                  )}
                </For>
              </div>
            </Show>
          </div>
          <Show when={user()}>
            {(u) => (
              <SidePane widthKey="users.paneWidth" class="svc-pane" label={u().fullName || u().name}>
                <header class="ctr-pane-head">
                  <span class={["acct-avatar small", { off: !!u().shadow?.disabled, sys: u().system }]}>{initials(u())}</span>
                  <div class="ctr-pane-title">
                    <h3>{u().fullName || u().name}</h3>
                    <p class="muted">
                      {[u().name, u().system ? t("users.systemAccount") : "", isMe(u()) ? t("users.you") : "", u().shadow?.disabled ? t("users.disabledBadge") : ""].filter(Boolean).join(" · ")}
                    </p>
                  </div>
                  <button class="icon-btn" title={t("common.close")} onClick={() => setSelected({})}>
                    ✕
                  </button>
                </header>
                <div class="ctr-pane-acts">
                  <button class="btn btn-small" disabled={busy()} onClick={() => setSheet({ kind: "edit", user: u().name })}>{t("users.edit")}</button>
                  <button class="btn btn-small" disabled={busy()} onClick={() => setSheet({ kind: "password", user: u().name })}>{t("users.changePw")}</button>
                  <Show when={canDisable(u())}>
                    <button class="btn btn-small" disabled={busy()} onClick={() => toggleDisabled(u())}>{u().shadow?.disabled ? t("users.enable") : t("users.disableEllipsis")}</button>
                  </Show>
                  <Show when={canDelete(u())}>
                    <button class="btn btn-small ctr-remove" disabled={busy()} onClick={() => setSheet({ kind: "delete-user", user: u().name })}>{t("users.deleteEllipsis")}</button>
                  </Show>
                </div>
                <div class="ctr-details acct-body">
                  <Show when={data()?.adminGroup && u().uid !== 0}>
                    <div class="acct-admin">
                      <div>
                        <strong>{t("users.administrator")}</strong>
                        <p class="muted">{t("users.canSudo", { group: data()?.adminGroup ?? "" })}</p>
                      </div>
                      <Switch on={u().admin} label={t("users.administrator")} disabled={busy() || (isMe(u()) && u().admin)} onChange={() => toggleAdmin(u())} />
                    </div>
                  </Show>
                  <section>
                    <div class="ctr-kv">
                      <span class="muted">{t("users.uid")}</span>
                      <span>{u().uid}</span>
                    </div>
                    <div class="ctr-kv">
                      <span class="muted">{t("users.primaryGroup")}</span>
                      <span>{u().group}</span>
                    </div>
                    <div class="ctr-kv">
                      <span class="muted">{t("users.home")}</span>
                      <span>{u().home}</span>
                    </div>
                    <div class="ctr-kv">
                      <span class="muted">{t("users.shell")}</span>
                      <span title={u().shell}>{shellName(u().shell)}</span>
                    </div>
                    <div class="ctr-kv">
                      <span class="muted">{t("users.password")}</span>
                      <span class={{ muted: !u().shadow }}>{u().shadow ? passwordLabel(u()) : t("users.unlockToSee")}</span>
                    </div>
                  </section>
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
                                const who = u();
                                const from = g();
                                const ok = await confirmAction(t("users.removeUserFromTitle", { member: who.name, group: from }), "", t("common.remove"), true);
                                if (ok) setGroups(who, without(from), t("users.userRemovedFrom", { member: who.name, group: from }));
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
              </SidePane>
            )}
          </Show>
          <GroupPane />
        </div>
      </section>

      <Show when={sheet()?.kind === "new-user"}>
        <NewUserSheet />
      </Show>
      <Show when={sheet()?.kind === "new-group"}>
        <NewGroupSheet />
      </Show>
      <Show when={sheet()?.kind === "password" && sheetUser()}>
        <PasswordSheet user={sheetUser()!} />
      </Show>
      <Show when={sheet()?.kind === "edit" && sheetUser()}>
        <EditSheet user={sheetUser()!} />
      </Show>
      <Show when={sheet()?.kind === "delete-user" && sheetUser()}>
        <DeleteSheet user={sheetUser()!} />
      </Show>
    </div>
  );

  // ---------- pieces (closures over the state above) ----------

  /** the options of a "+ …" list, the system's own after the others */
  function Choices(p: { names: string[]; system: string[] }) {
    return (
      <>
        <For each={p.names} keyed={(n) => n}>
          {(n) => <option value={n()}>{n()}</option>}
        </For>
        <Show when={p.system.length}>
          <optgroup label={t("tasks.system")}>
            <For each={p.system} keyed={(n) => n}>
              {(n) => <option value={n()}>{n()}</option>}
            </For>
          </optgroup>
        </Show>
      </>
    );
  }

  function AddToGroup(p: { user: SysUser }) {
    const options = (v: View) => groupsIn(v).map((g) => g.name).filter((n) => n !== p.user.group && !p.user.groups.includes(n));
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
        <Choices names={options("groups")} system={options("systemGroups")} />
      </select>
    );
  }

  function GroupPane() {
    const others = (g: SysGroup, v: View) => usersIn(v).map((u) => u.name).filter((n) => !g.members.includes(n) && !g.primary.includes(n));
    return (
      <Show when={group()}>
        {(g) => (
          <SidePane widthKey="users.paneWidth" class="svc-pane" label={g().name}>
            <header class="ctr-pane-head">
              <span class="acct-avatar small group">
                <IconGroup size={14} />
              </span>
              <div class="ctr-pane-title">
                <h3>{g().name}</h3>
                <p class="muted">{[t("users.groupId", { gid: String(g().gid) }), g().system ? t("users.systemGroup") : ""].filter(Boolean).join(" · ")}</p>
              </div>
              <button class="icon-btn" title={t("common.close")} onClick={() => setSelected({})}>
                ✕
              </button>
            </header>
            <Show when={!g().system}>
              <div class="ctr-pane-acts">
                <button class="btn btn-small ctr-remove" disabled={busy() || g().primary.length > 0} title={g().primary.length ? t("users.isPrimary") : ""} onClick={() => deleteGroup(g())}>
                  {t("users.deleteEllipsis")}
                </button>
              </div>
            </Show>
            <Show when={g().name === data()?.adminGroup}>
              <div class="banner">
                <IconWarning size={15} />
                <span>{t("users.adminsText")}</span>
              </div>
            </Show>
            <div class="ctr-details acct-body">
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
                    <Choices names={others(g(), "users")} system={others(g(), "systemUsers")} />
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
          </SidePane>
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
        setView("users");
        setSelected({ user: name() });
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
        setView("groups");
        setSelected({ group: name() });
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
      if (await change(() => api.deleteUser(p.user.name, removeHome()), t("users.userDeleted", { name: p.user.name }))) setSheet(null);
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

