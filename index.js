(function () {
    "use strict";

    /*
     * Account Switcher for Endcord (EXPERIMENTAL, v0.3.5)
     *
     * - "Switch account" menu using Discord's own multi-account code
     * - "Add or manage accounts" button (opens Discord's Manage Accounts screen)
     * - A "Switch account" row inside the Change Online Status sheet (best effort)
     * - Optional animations when you switch to or add an account
     *
     * It never reads, stores or sends tokens.
     *
     * Open: slash command /switch-account, the status sheet row,
     * or Endcord > Plugins > Account Switcher > Settings
     */

    var NAME = "Account Switcher";
    var VERSION = "0.3.5";

    var vd = vendetta;
    var metro = vd.metro;
    var common = metro.common;
    var React = common.React;
    var RN = common.ReactNative;
    var h = React.createElement;
    var View = RN.View, Text = RN.Text, Image = RN.Image, Pressable = RN.Pressable,
        ScrollView = RN.ScrollView, Switch = RN.Switch, Animated = RN.Animated, Easing = RN.Easing;
    var patcher = vd.patcher;
    var S = vd.plugin.storage;
    var log = vd.logger;

    var C = {
        bg: "#1e1f22", card: "#2b2d31", card2: "#313338", line: "#3f4147",
        text: "#f2f3f5", muted: "#b5bac1", faint: "#80848e",
        brand: "#5865f2", green: "#23a55a", red: "#da373c", neutral: "#4e5058",
    };

    var STORE_NAMES = ["MultiAccountStore", "MultiAccountsStore", "AccountStore"];
    var LIST_GETTERS = ["getUsers", "getValidUsers", "getAccounts", "getAllAccounts"];
    var SWITCH_NAMES = ["switchAccount", "switchToAccount", "switchUser", "setActiveAccount"];
    var SCAN_FILE = /multi_?accounts?|account_?switch|switch_?account|login_?accounts?/i;
    var STATUS_FILE = /status/i;
    var TARGET_LABELS = ["Set a custom status", "Set a Custom Status", "Set Custom Status"];
    var TARGET_RE = /^\s*set (a )?custom status\s*$/i;
    var PROP_KEYS = ["label", "text", "title", "children"];
    var NOTE_RE = /status|online|idle|disturb|invisible|account|custom/i;
    var ROW_KEY = "acct-switch-row";

    var ANIMS = [
        { value: "drop", label: "Drop" },
        { value: "ripple", label: "Ripple" },
        { value: "pop", label: "Pop" },
        { value: "burst", label: "Burst" },
        { value: "pulse", label: "Pulse" },
    ];
    var DURATION = { drop: 2800, ripple: 2800, pop: 2200, burst: 2600, pulse: 3000 };

    var unpatches = [];
    var SHEET = { candidates: 0, patched: 0, hit: false, via: "", sawTarget: false, table: "not tried", labels: [], calls: 0, deep: "off" };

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

    function propsAll() {
        try { return metro.findByProps.apply(metro, arguments); } catch (e) { return null; }
    }

    function currentUser() {
        var us = store("UserStore");
        try { return us && us.getCurrentUser ? us.getCurrentUser() : null; } catch (e) { return null; }
    }

    function currentId() {
        var u = currentUser();
        return u ? String(u.id) : "";
    }

    function nameOf(u) {
        return u ? (u.globalName || u.global_name || u.username || "Account") : "Account";
    }

    function avatarOf(u) {
        try {
            if (u && typeof u.getAvatarURL === "function") {
                var a = u.getAvatarURL(undefined, 128);
                if (a) return typeof a === "string" ? a : (a.uri || "");
            }
        } catch (e) { }
        if (u && u.id && u.avatar) return "https://cdn.discordapp.com/avatars/" + u.id + "/" + u.avatar + ".png?size=128";
        return "";
    }

    function animOn() {
        try { return S.animOn !== false; } catch (e) { return true; }
    }

    function animKind() {
        try {
            var k = S.anim;
            return ANIMS.some(function (a) { return a.value === k; }) ? k : "drop";
        } catch (e) { return "drop"; }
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
            accounts.push({ id: String(id), name: nameOf(u), user: u });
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
            if (currentId() === before) toast("The account did not change. Open Status.");
        }, 4000);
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

    // Lists modules whose file path matches (for bug reports)
    function scanModules(re, limit) {
        var out = [];
        var mods = metro.modules || {};
        Object.keys(mods).forEach(function (k) {
            if (out.length >= (limit || 40)) return;
            var m = mods[k];
            var fp = m && m.__filePath;
            if (typeof fp !== "string" || !re.test(fp)) return;
            var keys = [];
            try {
                var ex = m.publicModule && m.publicModule.exports;
                if (ex && (typeof ex === "object" || typeof ex === "function")) keys = Object.keys(ex).slice(0, 12);
            } catch (e) { }
            out.push(fp + (keys.length ? "  [" + keys.join(", ") + "]" : ""));
        });
        return out;
    }

    function sheetState() {
        if (SHEET.hit) return "row added" + (SHEET.via ? " via " + SHEET.via : "");
        if (SHEET.sawTarget) return "found the row but could not add ours";
        if (SHEET.patched) return "ready, open the status sheet";
        return "no matching modules";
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
            "status sheet row: " + sheetState() + " (" + SHEET.patched + " hooks in " + SHEET.candidates + " status modules)",
            "table row hook: " + SHEET.table + " (rows rendered: " + SHEET.calls + ")",
            "deep hook: " + SHEET.deep,
            "rows seen: " + (SHEET.labels.length ? SHEET.labels.join(" | ") : "none yet"),
            "animations: " + (animOn() ? animKind() : "off"),
            "current user id set: " + (currentId() ? "yes" : "no"),
        ];
        if (scan && scan.length) { lines.push("", "module scan:"); lines = lines.concat(scan); }
        return lines.join("\n");
    }

    // ================================================================
    // Animations
    // ================================================================

    function ring(t, start, maxScale, color) {
        var end = Math.min(start + 0.06, 0.99);
        return h(Animated.View, {
            key: "ring" + start, pointerEvents: "none",
            style: {
                position: "absolute", width: 120, height: 120, borderRadius: 60, borderWidth: 3, borderColor: color,
                opacity: t.interpolate({ inputRange: [0, start, end, 1], outputRange: [0, 0, 0.75, 0] }),
                transform: [{ scale: t.interpolate({ inputRange: [0, start, 1], outputRange: [0.5, 0.5, maxScale] }) }],
            },
        });
    }

    var DOT_COLORS = ["#5865f2", "#23a55a", "#f0b232", "#ec4899", "#0ea5e9", "#a855f7"];

    function dot(t, i, total) {
        var ang = (i / total) * Math.PI * 2;
        var dx = Math.cos(ang) * 105, dy = Math.sin(ang) * 105;
        return h(Animated.View, {
            key: "dot" + i, pointerEvents: "none",
            style: {
                position: "absolute", width: 10, height: 10, borderRadius: 5, backgroundColor: DOT_COLORS[i % DOT_COLORS.length],
                opacity: t.interpolate({ inputRange: [0, 0.14, 0.2, 0.65, 0.8, 1], outputRange: [0, 0, 1, 1, 0, 0] }),
                transform: [
                    { translateX: t.interpolate({ inputRange: [0, 0.14, 0.8, 1], outputRange: [0, 0, dx, dx] }) },
                    { translateY: t.interpolate({ inputRange: [0, 0.14, 0.8, 1], outputRange: [0, 0, dy, dy] }) },
                ],
            },
        });
    }

    function AnimView(p) {
        var tRef = React.useRef(null);
        if (tRef.current === null) tRef.current = new Animated.Value(0);
        var t = tRef.current;
        var kind = p.kind || "drop";

        React.useEffect(function () {
            var a = Animated.timing(t, { toValue: 1, duration: DURATION[kind] || 2600, easing: Easing.linear, useNativeDriver: true });
            a.start(function (r) { if (r && r.finished && p.onDone) p.onDone(); });
            return function () { a.stop(); };
        }, []);

        var name = p.name || "Account";
        var avatar = p.uri
            ? h(Image, { source: { uri: p.uri }, style: { width: 96, height: 96, borderRadius: 48, borderWidth: 3, borderColor: "#fff", backgroundColor: C.card2 } })
            : h(View, { style: { width: 96, height: 96, borderRadius: 48, backgroundColor: C.brand, alignItems: "center", justifyContent: "center", borderWidth: 3, borderColor: "#fff" } },
                h(Text, { style: { color: "#fff", fontSize: 40, fontWeight: "900" } }, String(name).charAt(0).toUpperCase()));

        var kids = [];
        var avStyle;

        if (kind === "drop") {
            [0.3, 0.42, 0.54].forEach(function (s) { kids.push(ring(t, s, 2.2, C.brand)); });
            avStyle = {
                opacity: t.interpolate({ inputRange: [0, 0.05], outputRange: [0, 1], extrapolate: "clamp" }),
                transform: [
                    { translateY: t.interpolate({ inputRange: [0, 0.3, 0.4, 0.48, 0.54, 0.6, 1], outputRange: [-190, 0, -30, 0, -9, 0, 0] }) },
                    { scale: t.interpolate({ inputRange: [0, 0.3, 0.34, 0.42, 1], outputRange: [1, 1, 0.86, 1, 1] }) },
                ],
            };
        } else if (kind === "ripple") {
            [0.05, 0.2, 0.35].forEach(function (s) { kids.push(ring(t, s, 2.2, C.brand)); });
            avStyle = {
                opacity: t.interpolate({ inputRange: [0, 0.1], outputRange: [0, 1], extrapolate: "clamp" }),
                transform: [{ scale: t.interpolate({ inputRange: [0, 0.15, 0.28, 1], outputRange: [0.2, 1.12, 1, 1] }) }],
            };
        } else if (kind === "burst") {
            for (var i = 0; i < 14; i++) kids.push(dot(t, i, 14));
            avStyle = {
                opacity: t.interpolate({ inputRange: [0, 0.1], outputRange: [0, 1], extrapolate: "clamp" }),
                transform: [{ scale: t.interpolate({ inputRange: [0, 0.12, 0.22, 0.3, 1], outputRange: [0, 1.3, 0.9, 1, 1] }) }],
            };
        } else if (kind === "pulse") {
            [0.1, 0.3, 0.5].forEach(function (s) { kids.push(ring(t, s, 2.0, C.green)); });
            avStyle = {
                opacity: t.interpolate({ inputRange: [0, 0.08], outputRange: [0, 1], extrapolate: "clamp" }),
                transform: [{ scale: t.interpolate({ inputRange: [0, 0.1, 0.2, 0.3, 0.4, 0.5, 1], outputRange: [0.3, 1, 1.08, 1, 1.08, 1, 1] }) }],
            };
        } else {
            kids.push(ring(t, 0.1, 2.2, C.brand));
            avStyle = {
                opacity: t.interpolate({ inputRange: [0, 0.08], outputRange: [0, 1], extrapolate: "clamp" }),
                transform: [{ scale: t.interpolate({ inputRange: [0, 0.12, 0.22, 0.3, 1], outputRange: [0, 1.3, 0.9, 1, 1] }) }],
            };
        }

        kids.push(h(Animated.View, { key: "avatar", style: avStyle }, avatar));
        kids.push(h(Animated.View, {
            key: "label", pointerEvents: "none",
            style: {
                position: "absolute", bottom: 14, alignItems: "center",
                opacity: t.interpolate({ inputRange: [0, 0.35, 0.5, 1], outputRange: [0, 0, 1, 1] }),
            },
        },
            h(Text, { style: { color: "#fff", fontSize: 13, fontWeight: "700", opacity: 0.8 } }, p.title || ""),
            h(Text, { style: { color: "#fff", fontSize: 22, fontWeight: "900" } }, name)));

        return h(Animated.View, {
            style: {
                width: 280, height: 300, alignItems: "center", justifyContent: "center",
                opacity: t.interpolate({ inputRange: [0, 0.03, 0.9, 1], outputRange: [0, 1, 1, 0] }),
            },
        }, kids);
    }

    var playing = false;

    // Plays inside a normal dialog (always has a Nice button, can never get stuck)
    // opts: { user, title, kind }
    function playAnimation(opts) {
        opts = opts || {};
        if (!animOn() || playing) return;
        var kind = opts.kind || animKind();
        playing = true;
        var finished = false;
        function done() {
            if (finished) return;
            finished = true;
            playing = false;
        }
        try {
            vd.ui.alerts.showConfirmationAlert({
                title: NAME,
                content: h(AnimView, {
                    kind: kind, uri: avatarOf(opts.user), name: nameOf(opts.user),
                    title: opts.title || "", onDone: function () { },
                }),
                confirmText: "Nice",
                onConfirm: function () { done(); },
            });
        } catch (e) {
            playing = false;
            toast("Animation failed: " + errText(e));
            return;
        }
        setTimeout(done, (DURATION[kind] || 2600) + 1500);
    }

    // Detects added accounts and account changes
    var watch = { ids: null, me: null, last: 0 };

    function watchTick() {
        try {
            var res = listAccounts();
            var ids = res.accounts.map(function (a) { return a.id; });
            var me = currentId();
            if (watch.ids === null) { watch.ids = ids; watch.me = me; return; }
            var prev = watch.ids;
            var added = res.accounts.filter(function (a) { return prev.indexOf(a.id) === -1; })[0];
            var switched = !!(me && watch.me && me !== watch.me);
            watch.ids = ids;
            watch.me = me;
            if (!added && !switched) return;
            var now = Date.now();
            if (now - watch.last < 4000) return;
            watch.last = now;
            playAnimation({
                user: switched ? currentUser() : added.user,
                title: added ? "Welcome" : "Switched to",
            });
        } catch (e) { }
    }

    // ================================================================
    // Row inside the "Change Online Status" sheet
    // ================================================================

    function textOf(el) {
        var c = el && el.props ? el.props.children : null;
        if (typeof c === "string") return c;
        if (Array.isArray(c) && c.every(function (x) { return typeof x === "string" || typeof x === "number"; })) return c.join("");
        return null;
    }

    function isTarget(node) {
        if (!React.isValidElement(node)) return false;
        var p = node.props || {};
        if (typeof p.label === "string" && TARGET_LABELS.indexOf(p.label) !== -1) return true;
        var t = textOf(node);
        return t !== null && TARGET_LABELS.indexOf(t.trim()) !== -1;
    }

    function makeRow(src) {
        var p = src.props || {};
        var extra = { key: ROW_KEY, onPress: function () { openMenu(); }, icon: undefined };
        if (typeof p.label === "string") extra.label = "Switch account";
        else extra.children = "Switch account";
        return React.cloneElement(src, extra);
    }

    function injectRow(node, depth) {
        if (!node || depth > 16) return null;
        if (Array.isArray(node)) {
            for (var i = 0; i < node.length; i++) {
                if (React.isValidElement(node[i]) && node[i].key === ROW_KEY) return null;
            }
            for (var j = 0; j < node.length; j++) {
                if (isTarget(node[j])) {
                    var copy = node.slice();
                    copy.splice(j + 1, 0, makeRow(node[j]));
                    return copy;
                }
            }
            for (var k = 0; k < node.length; k++) {
                var r = injectRow(node[k], depth + 1);
                if (r) { var c2 = node.slice(); c2[k] = r; return c2; }
            }
            return null;
        }
        if (!React.isValidElement(node)) return null;
        if (node.key === ROW_KEY) return null;
        var kids = node.props ? node.props.children : null;
        if (kids === null || kids === undefined || typeof kids === "string") return null;
        if (isTarget(kids)) return React.cloneElement(node, undefined, kids, makeRow(kids));
        var nk = injectRow(kids, depth + 1);
        return nk ? React.cloneElement(node, undefined, nk) : null;
    }

    function hook(obj, key) {
        unpatches.push(patcher.after(key, obj, function (args, res) {
            try {
                if (!res) return;
                var out = injectRow(res, 0);
                if (out) { SHEET.hit = true; return out; }
            } catch (e) { }
        }));
        SHEET.patched++;
    }

    function patchStatusSheet() {
        var mods = metro.modules || {};
        var count = 0;
        Object.keys(mods).forEach(function (k) {
            if (count >= 80) return;
            var m = mods[k];
            var fp = m && m.__filePath;
            if (typeof fp !== "string" || !STATUS_FILE.test(fp)) return;
            var ex = null;
            try { ex = m.publicModule && m.publicModule.exports; } catch (e) { ex = null; }
            if (!ex || typeof ex !== "object") return;
            SHEET.candidates++;
            count++;
            Object.keys(ex).forEach(function (name) {
                try {
                    var fn = ex[name];
                    if (typeof fn === "function" && !(fn.prototype && fn.prototype.render)) hook(ex, name);
                    else if (fn && typeof fn === "object" && typeof fn.type === "function") hook(fn, "type");
                    else if (fn && typeof fn === "object" && typeof fn.render === "function") hook(fn, "render");
                } catch (e) { }
            });
        });
    }

    function deepOn() {
        try { return S.deepHook === true; } catch (e) { return false; }
    }

    // Builds "<original row> + <our Switch account row>" as one fragment
    function siblingFor(type, p, res, via, key) {
        var extra = {};
        Object.keys(p).forEach(function (k) { extra[k] = p[k]; });
        extra.key = ROW_KEY;
        extra[key || "label"] = "Switch account";
        extra.onPress = function () { openMenu(); };
        extra.icon = undefined;
        extra.trailing = undefined;
        extra.subLabel = undefined;
        SHEET.hit = true;
        SHEET.via = via;
        return React.createElement(React.Fragment, null, res, React.createElement(type, extra));
    }

    // Our own "Switch account" card, built from Discord's design components
    function sheetRow() {
        var ds = propsAll("TableRow", "TableRowGroup");
        if (!ds || !ds.TableRow || !ds.TableRowGroup) return null;
        return React.createElement(ds.TableRowGroup, { key: ROW_KEY },
            React.createElement(ds.TableRow, { label: "Switch account", arrow: true, onPress: function () { openMenu(); } }));
    }

    // The Change Online Status sheet has a group titled "Online Status".
    // When the element that holds that group is created, add our card after its last child.
    function appendToSheet(res) {
        var kids = res.props.children;
        if (!kids || typeof kids !== "object") return null;
        var list = [];
        (function flat(x, d) {
            if (list.length > 60 || d > 3) return;
            if (Array.isArray(x)) x.forEach(function (y) { flat(y, d + 1); });
            else if (x !== null && x !== undefined && x !== false && x !== true) list.push(x);
        })(kids, 0);
        var found = false;
        for (var i = 0; i < list.length; i++) {
            var c = list[i];
            if (!c || typeof c !== "object") continue;
            if (c.key === ROW_KEY) return null;
            if (c.props && c.props.title === "Online Status") found = true;
        }
        if (!found) return null;
        var row = sheetRow();
        if (!row) { noteRaw("sheet found, but no TableRow to copy"); return null; }
        SHEET.hit = true;
        SHEET.via = "sheet body";
        noteRaw("sheet body found (" + list.length + " children)");
        return React.cloneElement.apply(React, [res, undefined].concat(list, [row]));
    }

    // Experimental: looks at every element that gets created (opt-in, needs a reload)
    function patchDeep() {
        function wrap(args, res) {
            try {
                var type = args && args[0];
                var p = args && args[1];
                if (res && res.props && res.key !== ROW_KEY && res.props.children) {
                    var appended = appendToSheet(res);
                    if (appended) return appended;
                }
                if (typeof args[2] === "string" && TARGET_RE.test(args[2])) noteRaw("child:" + args[2].trim());
                if (!p || typeof p !== "object") return;
                noteLabel(p, "el");
                var key = targetKey(p);
                if (!key || !type || typeof type === "string") return;
                if (key === "children" && typeof p.onPress !== "function") { noteRaw("textnode only (not a pressable row)"); return; }
                SHEET.sawTarget = true;
                return siblingFor(type, p, res, "createElement", key);
            } catch (e) { }
        }
        var n = 0;
        unpatches.push(patcher.after("createElement", React, wrap));
        n++;
        var rt = propsAll("jsx", "jsxs");
        if (rt) {
            if (typeof rt.jsx === "function") { unpatches.push(patcher.after("jsx", rt, wrap)); n++; }
            if (typeof rt.jsxs === "function") { unpatches.push(patcher.after("jsxs", rt, wrap)); n++; }
        }
        SHEET.deep = "on (" + n + " hooks)";
    }

    // Which prop of this element holds the "Set a custom status" text ("" if none)
    function targetKey(p) {
        if (!p || typeof p !== "object") return "";
        for (var i = 0; i < PROP_KEYS.length; i++) {
            var v = p[PROP_KEYS[i]];
            if (typeof v === "string" && TARGET_RE.test(v)) return PROP_KEYS[i];
        }
        return "";
    }

    function noteRaw(k) {
        if (SHEET.labels.indexOf(k) === -1 && SHEET.labels.length < 60) SHEET.labels.push(k);
    }

    function noteLabel(p, tag) {
        if (!p || typeof p !== "object") return;
        for (var i = 0; i < PROP_KEYS.length; i++) {
            var v = p[PROP_KEYS[i]];
            if (typeof v === "string" && v.length < 60 && NOTE_RE.test(v)) noteRaw(tag + ":" + PROP_KEYS[i] + "=" + v);
        }
    }

    // Hooks the design system's TableRow, so it works whichever sheet shows the row
    function patchTableRow() {
        var ds = propsAll("TableRow", "TableRowGroup");
        if (!ds) { SHEET.table = "design module not found"; return false; }
        var Row = ds.TableRow;
        try {
            if (typeof ds.TableRadioRow === "function") {
                unpatches.push(patcher.after("TableRadioRow", ds, function (args) { try { noteLabel(args && args[0], "radio"); } catch (e) { } }));
            }
        } catch (e) { }
        function wrap(args, res) {
            try {
                var p = args && args[0];
                noteLabel(p, "row");
                SHEET.calls++;
                if (!p || targetKey(p) !== "label") return;
                SHEET.sawTarget = true;
                if (SHEET.deep.indexOf("on") === 0) return;
                return siblingFor(ds.TableRow, p, res, "TableRow", "label");
            } catch (e) { }
        }
        if (typeof Row === "function") { unpatches.push(patcher.after("TableRow", ds, wrap)); SHEET.table = "hooked (function)"; }
        else if (Row && typeof Row === "object" && typeof Row.type === "function") { unpatches.push(patcher.after("type", Row, wrap)); SHEET.table = "hooked (memo)"; }
        else if (Row && typeof Row === "object" && typeof Row.render === "function") { unpatches.push(patcher.after("render", Row, wrap)); SHEET.table = "hooked (ref)"; }
        else { SHEET.table = "unsupported type: " + typeof Row; return false; }
        SHEET.patched++;
        return true;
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

    function Segments(p) {
        return h(View, { style: { flexDirection: "row", backgroundColor: C.bg, borderRadius: 10, padding: 3, marginBottom: 10 } },
            p.options.map(function (o) {
                var on = o.value === p.value;
                return h(Pressable, {
                    key: o.value, onPress: function () { p.onChange(o.value); },
                    style: { flex: 1, paddingVertical: 8, borderRadius: 8, alignItems: "center", backgroundColor: on ? C.card2 : "transparent" },
                }, h(Text, { style: { color: on ? C.text : C.muted, fontWeight: on ? "800" : "600", fontSize: 12 } }, o.label));
            }));
    }

    function Menu() {
        var tick = React.useState(0);
        var scanSt = React.useState(null);
        var prevSt = React.useState(0);
        function refresh() { tick[1](function (x) { return x + 1; }); }
        var res = listAccounts();
        var sw = findSwitch();
        var me = currentId();
        var on = animOn();
        var kind = animKind();

        return h(View, { style: { padding: 14 } },
            h(View, { style: { backgroundColor: C.brand, borderRadius: 16, padding: 16, marginBottom: 12 } },
                h(Text, { style: { color: "#fff", fontSize: 22, fontWeight: "900" } }, "Switch account"),
                h(Text, { style: { color: "rgba(255,255,255,0.85)", marginTop: 4, fontSize: 13 } }, "Uses Discord's own account switching. No tokens are read or stored.")),

            h(Card, null,
                h(Label, null, "Accounts (" + res.accounts.length + ")"),
                res.accounts.length === 0
                    ? h(Text, { style: { color: C.muted } }, "No accounts found. Tap the Add or manage accounts button below to add your second account, then reopen this menu.")
                    : res.accounts.map(function (a, i) {
                        var cur = a.id === me;
                        return h(View, { key: a.id, style: { flexDirection: "row", alignItems: "center", paddingVertical: 10, borderTopWidth: i ? 1 : 0, borderTopColor: C.line } },
                            h(View, { style: { flex: 1 } },
                                h(Text, { style: { color: C.text, fontSize: 15, fontWeight: "700" } }, a.name),
                                h(Text, { style: { color: C.faint, fontSize: 12 } }, "id ..." + a.id.slice(-4))),
                            cur ? h(Text, { style: { color: C.green, fontWeight: "800", fontSize: 12 } }, "CURRENT")
                                : h(Btn, { label: "Switch", onPress: function () { switchTo(a); } }));
                    }),
                h(Btn, { label: "Add or manage accounts", kind: "ghost", style: { marginTop: 10 }, onPress: openManage })),

            h(Card, null,
                h(Label, null, "Animations"),
                h(View, { style: { flexDirection: "row", alignItems: "center", marginBottom: 10 } },
                    h(View, { style: { flex: 1, paddingRight: 10 } },
                        h(Text, { style: { color: C.text, fontSize: 15, fontWeight: "600" } }, "Play an animation"),
                        h(Text, { style: { color: C.faint, fontSize: 12, marginTop: 2 } }, "When you switch to or add an account")),
                    h(Switch, {
                        value: on, trackColor: { true: C.brand, false: C.neutral }, thumbColor: "#fff",
                        onValueChange: function (v) { try { S.animOn = !!v; } catch (e) { } refresh(); },
                    })),
                on ? h(View, null,
                    h(Segments, { options: ANIMS, value: kind, onChange: function (v) { try { S.anim = v; } catch (e) { } refresh(); } }),
                    h(Btn, { label: "Preview", kind: "ghost", onPress: function () { prevSt[1](Date.now()); } }),
                    prevSt[0] ? h(View, { style: { marginTop: 10, height: 300, borderRadius: 12, backgroundColor: C.bg, overflow: "hidden", alignItems: "center", justifyContent: "center" } },
                        h(AnimView, { key: prevSt[0], kind: kind, uri: avatarOf(currentUser()), name: nameOf(currentUser()), title: "Preview", onDone: function () { } })) : null) : null),

            h(Card, null,
                h(Label, null, "Status"),
                h(Row, { ok: !!res.storeName, text: "Account store: " + (res.storeName || "not found") }),
                h(Row, { ok: res.accounts.length > 0, text: "Accounts found: " + res.accounts.length }),
                h(Row, { ok: !!sw, text: "Switch function: " + (sw ? sw.name : "not found") }),
                h(Row, { ok: !!findManageOpener(), text: "Manage Accounts screen: " + (findManageOpener() ? "found" : "not found") }),
                h(Row, { ok: SHEET.hit, text: "Status sheet row: " + sheetState() }),
                h(Text, { style: { color: C.faint, fontSize: 11, marginLeft: 20, marginBottom: 4 } },
                    "Table row hook: " + SHEET.table + " | rows rendered: " + SHEET.calls + " | deep hook: " + SHEET.deep + (SHEET.labels.length ? " | seen: " + SHEET.labels.slice(-8).join(", ") : "")),
                h(View, { style: { flexDirection: "row", alignItems: "center", marginTop: 8 } },
                    h(View, { style: { flex: 1, paddingRight: 10 } },
                        h(Text, { style: { color: C.text, fontSize: 14, fontWeight: "600" } }, "Experimental: deep row search"),
                        h(Text, { style: { color: C.faint, fontSize: 11, marginTop: 2 } }, "Finds the status sheet row anywhere. Reload Endcord after changing. Turn off if anything acts strange.")),
                    h(Switch, {
                        value: deepOn(), trackColor: { true: C.brand, false: C.neutral }, thumbColor: "#fff",
                        onValueChange: function (v) { try { S.deepHook = !!v; } catch (e) { } toast("Reload Endcord to apply"); refresh(); },
                    })),
                h(View, { style: { flexDirection: "row", marginTop: 10 } },
                    h(Btn, {
                        label: "Scan modules", kind: "ghost", style: { flex: 1 },
                        onPress: function () {
                            scanSt[1](scanModules(SCAN_FILE, 40).concat(["", "status modules:"], scanModules(STATUS_FILE, 120)));
                        },
                    }),
                    h(Btn, {
                        label: "Copy report", style: { flex: 1, marginLeft: 8 },
                        onPress: function () {
                            try { common.clipboard.setString(buildReport(scanSt[0])); toast("Report copied"); } catch (e) { toast("Copy failed"); }
                        },
                    })),
                scanSt[0] ? h(Text, { style: { color: C.faint, fontSize: 11, marginTop: 8 } }, scanSt[0].length + " lines scanned. Copy the report to share it.") : null),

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

    var timer = null;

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

            if (deepOn()) {
                try { patchDeep(); } catch (e) { SHEET.deep = "failed: " + errText(e); }
            }
            var rowOk = false;
            try { rowOk = patchTableRow(); } catch (e) { log.warn(NAME + ": TableRow patch failed", e); }
            if (!rowOk) {
                try { patchStatusSheet(); } catch (e) { log.warn(NAME + ": status sheet patch failed", e); }
            }

            watchTick();
            timer = setInterval(watchTick, 1500);
        },

        onUnload: function () {
            if (timer) clearInterval(timer);
            timer = null;
            unpatches.splice(0).forEach(function (u) { try { u(); } catch (e) { } });
        },

        settings: SettingsPage,
    };
})()
