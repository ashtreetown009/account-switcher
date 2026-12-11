(function () {
    "use strict";

    /*
     * Account Switcher for Endcord (EXPERIMENTAL, v0.2.0)
     *
     * Adds a "Switch account" menu that calls Discord's own multi-account code.
     * It never reads, stores or sends tokens: it only hands an account id to
     * Discord's own switch function.
     *
     * Open: slash command /switch-account or Endcord > Plugins > Account Switcher > Settings
     *
     * Discord's internal module names change between versions, so this plugin
     * looks them up at runtime and reports what it found in the Status card.
     */

    var NAME = "Account Switcher";
    var VERSION = "0.2.0";

    var vd = vendetta;
    var metro = vd.metro;
    var common = metro.common;
    var React = common.React;
    var RN = common.ReactNative;
    var h = React.createElement;
    var View = RN.View, Text = RN.Text, Pressable = RN.Pressable, ScrollView = RN.ScrollView;
    var log = vd.logger;

    var C = {
        bg: "#1e1f22", card: "#2b2d31", card2: "#313338", line: "#3f4147",
        text: "#f2f3f5", muted: "#b5bac1", faint: "#80848e",
        brand: "#5865f2", green: "#23a55a", red: "#da373c", neutral: "#4e5058",
    };

    // Names we try, in order. Check the Status card to see what was found.
    var STORE_NAMES = ["MultiAccountStore", "MultiAccountsStore", "AccountStore"];
    var LIST_GETTERS = ["getUsers", "getValidUsers", "getAccounts", "getAllAccounts"];
    var SWITCH_NAMES = ["switchAccount", "switchToAccount", "switchUser", "setActiveAccount"];
    var SCAN_FILE = /multi_?accounts?|account_?switch|switch_?account|login_?accounts?/i;

    var unpatches = [];

    // ================================================================
    // Helpers
    // ================================================================

    function toast(text) {
        try { vd.ui.toasts.showToast(String(text)); } catch (e) { }
    }

    function errText(e) {
        return e && e.message ? String(e.message) : String(e);
    }

    function store(name) {
        try { return metro.findByStoreName(name); } catch (e) { return null; }
    }

    function props(name) {
        try { return metro.findByProps(name); } catch (e) { return null; }
    }

    function currentUser() {
        var us = store("UserStore");
        try { return us && us.getCurrentUser ? us.getCurrentUser() : null; } catch (e) { return null; }
    }

    function currentId() {
        var u = currentUser();
        return u ? String(u.id) : "";
    }

    // ================================================================
    // Account discovery and switching
    // ================================================================

    function findAccountStore() {
        for (var i = 0; i < STORE_NAMES.length; i++) {
            var s = store(STORE_NAMES[i]);
            if (s) return { name: STORE_NAMES[i], store: s };
        }
        return null;
    }

    function userOf(x) {
        return x && typeof x === "object" && x.user && typeof x.user === "object" ? x.user : x;
    }

    function listAccounts() {
        var found = findAccountStore();
        if (!found) return { storeName: "", getter: "", accounts: [] };
        var raw = null, getter = "";
        for (var i = 0; i < LIST_GETTERS.length; i++) {
            var g = LIST_GETTERS[i];
            if (typeof found.store[g] === "function") {
                try { raw = found.store[g](); getter = g; } catch (e) { raw = null; }
                if (raw) break;
            }
        }
        var arr = Array.isArray(raw) ? raw
            : raw && typeof raw === "object" ? Object.keys(raw).map(function (k) { return raw[k]; })
            : [];
        var accounts = [];
        arr.forEach(function (x) {
            var u = userOf(x);
            if (!u || typeof u !== "object") return;
            var id = u.id || u.userId;
            if (!id) return;
            accounts.push({
                id: String(id),
                name: u.globalName || u.global_name || u.username || ("User " + id),
            });
        });
        return { storeName: found.name, getter: getter, accounts: accounts };
    }

    function findSwitch() {
        for (var i = 0; i < SWITCH_NAMES.length; i++) {
            var n = SWITCH_NAMES[i];
            var m = props(n);
            if (m && typeof m[n] === "function") return { name: n, mod: m };
        }
        return null;
    }

    function switchTo(acct) {
        var sw = findSwitch();
        if (!sw) { toast("No switch function found. Open Status for details."); return; }
        var before = currentId();
        try {
            var r = sw.mod[sw.name](acct.id);
            if (r && typeof r.then === "function") {
                r.catch(function (e) { toast("Switch failed: " + errText(e)); });
            }
        } catch (e) {
            toast("Switch failed: " + errText(e));
            return;
        }
        toast("Switching to " + acct.name + " ...");
        setTimeout(function () {
            toast(currentId() !== before ? "Now on " + acct.name : "The account did not change. Open Status.");
        }, 2500);
    }

    // Lists modules whose file path looks account-related (for bug reports)
    function scanModules() {
        var out = [];
        var mods = metro.modules || {};
        Object.keys(mods).forEach(function (k) {
            if (out.length >= 40) return;
            var m = mods[k];
            var fp = m && m.__filePath;
            if (typeof fp !== "string" || !SCAN_FILE.test(fp)) return;
            var keys = [];
            try {
                var ex = m.publicModule && m.publicModule.exports;
                if (ex && (typeof ex === "object" || typeof ex === "function")) keys = Object.keys(ex).slice(0, 12);
            } catch (e) { }
            out.push(fp + (keys.length ? "  [" + keys.join(", ") + "]" : ""));
        });
        return out;
    }

    // Finds a Discord module by the end of its file path and returns its exports
    function moduleByPath(suffix) {
        var mods = metro.modules || {};
        var keys = Object.keys(mods);
        for (var i = 0; i < keys.length; i++) {
            var m = mods[keys[i]];
            var fp = m && m.__filePath;
            if (typeof fp === "string" && fp.slice(-suffix.length) === suffix) {
                try { return m.publicModule && m.publicModule.exports; } catch (e) { return null; }
            }
        }
        return null;
    }

    // Discord's own "Manage Accounts" screen (where accounts are added)
    function findManageOpener() {
        var ex = moduleByPath("multi_account/native/openManageAccountsModal.tsx");
        var fn = ex && (typeof ex === "function" ? ex : ex.default);
        return typeof fn === "function" ? fn : null;
    }

    function openManage() {
        var fn = findManageOpener();
        if (!fn) { toast("Manage Accounts screen not found. Open Status."); return; }
        try {
            fn();
        } catch (e1) {
            try {
                var consts = moduleByPath("multi_account/Constants.tsx");
                var locs = consts && consts.MultiAccountSwitchLocation;
                var first = locs && typeof locs === "object" ? locs[Object.keys(locs)[0]] : undefined;
                fn(first);
            } catch (e2) {
                toast("Could not open Manage Accounts: " + errText(e2));
            }
        }
    }

    function buildReport(scan) {
        var res = listAccounts();
        var sw = findSwitch();
        var lines = [
            NAME + " " + VERSION,
            "account store: " + (res.storeName || "NOT FOUND") + (res.getter ? " via " + res.getter + "()" : ""),
            "accounts found: " + res.accounts.length,
            "switch function: " + (sw ? sw.name : "NOT FOUND"),
            "manage accounts screen: " + (findManageOpener() ? "found" : "NOT FOUND"),
            "current user id set: " + (currentId() ? "yes" : "no"),
        ];
        if (scan && scan.length) { lines.push("", "module scan:"); lines = lines.concat(scan); }
        return lines.join("\n");
    }

    // ================================================================
    // UI
    // ================================================================

    function Card(p) {
        return h(View, { style: { backgroundColor: C.card, borderRadius: 14, padding: 14, marginBottom: 12 } }, p.children);
    }

    function Label(p) {
        return h(Text, { style: { color: C.faint, fontSize: 12, fontWeight: "800", letterSpacing: 0.6, marginBottom: 8 } }, String(p.children).toUpperCase());
    }

    function Btn(p) {
        var bg = p.kind === "ghost" ? C.neutral : C.brand;
        return h(Pressable, {
            onPress: p.onPress,
            style: function (st) {
                return [{ backgroundColor: bg, opacity: st.pressed ? 0.8 : 1, borderRadius: 10, paddingVertical: 10, paddingHorizontal: 14, alignItems: "center" }, p.style];
            },
        }, h(Text, { style: { color: "#fff", fontWeight: "700", fontSize: 14 } }, p.label));
    }

    function Dot(p) {
        return h(View, { style: { width: 10, height: 10, borderRadius: 5, marginTop: 5, backgroundColor: p.ok ? C.green : C.red } });
    }

    function Row(p) {
        return h(View, { style: { flexDirection: "row", alignItems: "flex-start", paddingVertical: 4 } },
            h(Dot, { ok: p.ok }),
            h(Text, { style: { color: C.text, marginLeft: 10, flex: 1 } }, p.text));
    }

    function Menu() {
        var tick = React.useState(0);
        var scanSt = React.useState(null);
        var res = listAccounts();
        var sw = findSwitch();
        var me = currentId();

        return h(View, { style: { padding: 14 } },
            h(View, { style: { backgroundColor: C.brand, borderRadius: 16, padding: 16, marginBottom: 12 } },
                h(Text, { style: { color: "#fff", fontSize: 22, fontWeight: "900" } }, "Switch account"),
                h(Text, { style: { color: "rgba(255,255,255,0.85)", marginTop: 4, fontSize: 13 } }, "Uses Discord's own account switching. No tokens are read or stored.")),

            h(Card, null,
                h(Label, null, "Accounts (" + res.accounts.length + ")"),
                res.accounts.length === 0
                    ? h(Text, { style: { color: C.muted } }, "No accounts found. Tap the Add or manage accounts button below to add your second account, then reopen this menu.")
                    : res.accounts.map(function (a, i) {
                        var on = a.id === me;
                        return h(View, { key: a.id, style: { flexDirection: "row", alignItems: "center", paddingVertical: 10, borderTopWidth: i ? 1 : 0, borderTopColor: C.line } },
                            h(View, { style: { flex: 1 } },
                                h(Text, { style: { color: C.text, fontSize: 15, fontWeight: "700" } }, a.name),
                                h(Text, { style: { color: C.faint, fontSize: 12 } }, "id ..." + a.id.slice(-4))),
                            on ? h(Text, { style: { color: C.green, fontWeight: "800", fontSize: 12 } }, "CURRENT")
                                : h(Btn, { label: "Switch", onPress: function () { switchTo(a); } }));
                    }),
                h(Btn, { label: "Add or manage accounts", kind: "ghost", style: { marginTop: 10 }, onPress: openManage })),

            h(Card, null,
                h(Label, null, "Status"),
                h(Row, { ok: !!res.storeName, text: "Account store: " + (res.storeName || "not found") }),
                h(Row, { ok: res.accounts.length > 0, text: "Accounts found: " + res.accounts.length }),
                h(Row, { ok: !!sw, text: "Switch function: " + (sw ? sw.name : "not found") }),
                h(Row, { ok: !!findManageOpener(), text: "Manage Accounts screen: " + (findManageOpener() ? "found" : "not found") }),
                h(View, { style: { flexDirection: "row", marginTop: 10 } },
                    h(Btn, { label: "Scan modules", kind: "ghost", style: { flex: 1 }, onPress: function () { scanSt[1](scanModules()); tick[1](tick[0] + 1); } }),
                    h(Btn, {
                        label: "Copy report", style: { flex: 1, marginLeft: 8 },
                        onPress: function () {
                            try { common.clipboard.setString(buildReport(scanSt[0])); toast("Report copied"); } catch (e) { toast("Copy failed"); }
                        },
                    })),
                scanSt[0] ? h(Text, { style: { color: C.faint, fontSize: 11, marginTop: 8 } }, scanSt[0].length + " related modules found. Copy the report to share it.") : null),

            h(Text, { style: { color: C.faint, fontSize: 11, textAlign: "center", marginBottom: 12 } }, NAME + " " + VERSION + " (experimental)"));
    }

    function SettingsPage() {
        return h(ScrollView, { style: { flex: 1 } }, h(Menu, null));
    }

    function openMenu() {
        try {
            vd.ui.alerts.showConfirmationAlert({
                title: NAME,
                content: h(ScrollView, { style: { maxHeight: 560 }, nestedScrollEnabled: true }, h(Menu, null)),
                confirmText: "Done",
                onConfirm: function () { },
            });
        } catch (e) {
            toast("Could not open the menu: " + errText(e));
        }
    }

    // ================================================================
    // Start / stop
    // ================================================================

    return {
        onLoad: function () {
            try {
                unpatches.push(vd.commands.registerCommand({
                    name: "switch-account", displayName: "switch-account",
                    description: "Switch between your Discord accounts",
                    displayDescription: "Switch between your Discord accounts",
                    options: [], applicationId: "-1", inputType: 1, type: 1,
                    execute: function () { openMenu(); return null; },
                }));
            } catch (e) {
                log.warn(NAME + ": slash command failed", e);
            }
        },

        onUnload: function () {
            unpatches.splice(0).forEach(function (u) { try { u(); } catch (e) { } });
        },

        settings: SettingsPage,
    };
})()
