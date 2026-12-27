/**
 * Client-half test scaffolding.
 *
 * `lib/client.js` is a browser bundle: it registers itself with
 * `window.__ModuleLoader__` and takes react, react/jsx-runtime and react-dom
 * from the host.
 * This module loads those exact bytes with a stub loader, so the suite covers
 * the client half with no browser, no DSH and no network.
 *
 * The stubs are thin on purpose:
 *  - `useState` returns the injected git-status payload while preserving the key
 *    `useGitStatus` matches on, so no fetch, cache or EventSource is involved;
 *  - `useEffect` is a no-op, so the poll/stream machinery never starts;
 *  - `jsx`/`jsxs` return plain `{ type, props }` objects.
 * `expand()` then does React's job of calling function components, so a test
 * sees the element tree the DOM would.
 *
 * Adapted from the shape the suite already uses for the node half: real code,
 * fake host. No DSH involvement.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const CLIENT = join(dirname(fileURLToPath(import.meta.url)), "..", "lib", "client.js");

/** Call function components the way React would; leave host elements alone. */
export function expand(node) {
	if (node === null || node === void 0) return node;
	if (Array.isArray(node)) return node.map(expand);
	if (typeof node === "object" && node.props !== void 0) {
		const hoverKind = typeof node.type === "function" ? node.type.__dshGitBadgeTestKind : void 0;
		if (hoverKind !== void 0) {
			const props = { ...node.props };
			if (props.children !== void 0) props.children = expand(props.children);
			return { ...node, type: hoverKind, props };
		}
		if (typeof node.type === "function") return expand(node.type(node.props));
		return { ...node, props: { ...node.props, children: expand(node.props.children) } };
	}
	return node;
}

/** Every element in an expanded tree, in document order. */
export function elements(node, out = []) {
	if (Array.isArray(node)) {
		for (const child of node) elements(child, out);
		return out;
	}
	if (node !== null && typeof node === "object" && node.props !== void 0) {
		out.push(node);
		elements(node.props.children, out);
	}
	return out;
}

/** Concatenated text of an expanded tree. */
export function text(node) {
	if (node === null || node === void 0) return "";
	if (typeof node === "string" || typeof node === "number") return String(node);
	if (Array.isArray(node)) return node.map(text).join("");
	if (typeof node === "object" && node.props !== void 0) return text(node.props.children);
	return "";
}

/** A host element's children as an array, whatever shape it was built with. */
export function children(element) {
	const kids = element.props.children;
	if (kids === void 0 || kids === null) return [];
	return Array.isArray(kids) ? kids : [kids];
}

/**
 * A small locale service for the bundle: it keeps registered dictionaries and
 * resolves a namespace for one active language, with English as the fallback.
 * `bind` returns a live function, like the host service.
 */
function makeLocaleService(language) {
	const dictionaries = new Map();
	const lookup = (ns, key) => {
		const tables = dictionaries.get(ns) ?? {};
		const table = tables[language] ?? tables.en ?? {};
		return table[key] ?? tables.en?.[key] ?? key;
	};
	return {
		register: (ns, dicts) => {
			dictionaries.set(ns, { ...(dictionaries.get(ns) ?? {}), ...dicts });
			return () => {};
		},
		bind: (ns) => (key, params) => {
			let template = lookup(ns, key);
			if (typeof params === "object" && params !== null) {
				template = template.replace(/\{(\w+)\}/gu, (match, name) => (name in params ? String(params[name]) : match));
			}
			return template;
		}
	};
}

/**
 * The label/value rows of a card body, in order: [{ label, value }].
 *
 * A row is recognised by its shape — a div of exactly two children whose first
 * span carries the card-label style — so this keeps working when the row labels
 * or the row order change.
 */
export function rows(node) {
	return elements(node)
		.filter((element) => {
			const kids = children(element);
			return kids.length === 2 && kids[0]?.props?.style?.minWidth === "62px";
		})
		.map((row) => {
			const [label, value] = children(row);
			return { label: text(label), value: text(value) };
		});
}

/** A stand-in for the shell's standard kit: a selector hook over the sessions store. */
export const sessionsWithRunning = (running) => (select) => select({ byId: { "s-1": { running } } });

/**
 * Load the real client bundle and return a renderer per registered surface.
 * `apply()` is driven with a fake slots service that captures each registration
 * by slot name.
 *
 * Options:
 *  - `hover: true` makes the chip's `hovered` boolean state initialise true, which
 *    is how the card's extra fields are reached — the suite has no real pointer
 *    and no re-render, so hover is chosen at render time instead.
 *  - `sessions: true` supplies the sessions service the click-to-act path needs.
 *    Pass `{ result: { ok: false, error } }` to model a refused prompt. Every
 *    prompt call is recorded in `prompts`.
 */
export function createClient({ hover = false, settings = void 0, locale = void 0, sessions = void 0 } = {}) {
	const source = readFileSync(CLIENT, "utf8");
	const injected = { data: void 0, detail: void 0 };
	const configState = settings === void 0 ? void 0 : {
		order: Array.isArray(settings.order) ? [...settings.order] : void 0,
		writable: settings.writable !== false,
		accept: settings.accept !== false,
		mutations: [],
		getCalls: [],
		served: []
	};
	const formListeners = new Set();
	const form = configState === void 0 ? void 0 : {
		getSnapshot: () => ({
			status: "ready",
			value: configState.order === void 0 ? void 0 : { order: configState.order },
			writable: configState.writable,
			revision: 1
		}),
		subscribe: (listener) => {
			formListeners.add(listener);
			return () => formListeners.delete(listener);
		},
		mutate: async (ops) => {
			configState.mutations.push(ops);
			if (!configState.accept) return false;
			for (const op of ops) {
				if (op.op === "set" && op.path?.[0] === "order") configState.order = op.value;
			}
			for (const listener of [...formListeners]) listener();
			return true;
		}
	};
	const localeService = locale !== void 0
		? makeLocaleService(locale)
		: configState === void 0
			? void 0
			: makeLocaleService("en");
	const prompts = [];
	const promptResult = sessions !== null && typeof sessions === "object" && sessions.result !== void 0 ? sessions.result : { ok: true };
	const sessionsService = sessions === void 0 || sessions === false
		? void 0
		: {
			binding: () => ({
				session: {
					prompt: async (content, mode) => {
						prompts.push({ content, mode });
						return promptResult;
					}
				}
			})
		};
	// Every status-slot key the bundle asked for, in render order. A test uses
	// this to prove a surface fetched (or did not fetch) — `undefined` means
	// `useGitStatus` was given no target at all.
	const requests = [];
	let captured = null;
	const required = [];
	const element = (type, props) => ({ type, props });
	const react = {
		useState: (initial) => {
			// The git-status slot is a `{ key, data }` record; every OTHER useState is
			// ordinary local state and keeps its initial value — the payload would be
			// nonsense as a `hovered` boolean.
			const isStatusSlot = initial !== null && typeof initial === "object" && "key" in initial;
			if (!isStatusSlot) {
				if (initial === false && hover) return [true, () => {}];
				if (initial === null && hover) return [typeof hover === "string" ? hover : "pr", () => {}];
				return [initial, () => {}];
			}
			requests.push(initial.key);
			// The slot's own query string identifies it, which is what lets the
			// harness model LAZINESS honestly: a detail slot holds nothing until a
			// hover actually fetches it, so it is served only when `hover` says the
			// pointer arrived. Serving it unconditionally would make the lazy-fetch
			// contract look satisfied when it was not.
			const wantsDetail = typeof initial.key === "string" && initial.key.includes("detail=1");
			const data = wantsDetail ? (hover ? injected.detail : void 0) : injected.data;
			return [{ key: initial.key, data }, () => {}];
		},
		useEffect: () => {},
		// Effects are inert here. The hooks exist because the bundle declares them.
		useRef: (initial) => ({ current: initial }),
		useLayoutEffect: () => {}
	};
	const jsxRuntime = { jsx: element, jsxs: element, Fragment: "Fragment" };
	const reactDom = { createPortal: (node) => node };
	const fakeRequire = (id) => {
		required.push(id);
		if (id === "react/jsx-runtime") return jsxRuntime;
		if (id === "react-dom") return reactDom;
		return react;
	};
	new Function("window", "require", source)(
		{ __ModuleLoader__: { load: (module) => { captured = module; } } },
		fakeRequire
	);

	const registered = {};
	const registeredSpecs = {};
	const realInfo = console.info;
	// Diagnostics are captured rather than printed, so they are assertable instead of
	// test noise: apply()'s boot lines, and the FIRST row render's idle-gate line —
	// that one can only be known once the shell hands the component its props.
	const logs = [];
	const capture = (fn) => {
		console.info = (...args) => { logs.push(args.map(String).join(" ")); };
		try {
			return fn();
		} finally {
			console.info = realInfo;
		}
	};
	let client;
	capture(() => {
		client = captured.factory(fakeRequire);
		const markHover = (fn, kind) => {
			if (typeof fn === "function") fn.__dshGitBadgeTestKind = kind;
		};
		markHover(client.__internals.Tooltip, "Tooltip");
		markHover(client.__internals.HoverCard, "HoverCard");
		const disposers = [];
		const slots = {
			inject: (_name, callback) => callback(),
			register: (spec, component) => {
				registered[spec.name] = component;
				registeredSpecs[spec.name] = spec;
				return () => {};
			},
			spec: () => void 0
		};
		const ctx = {
			slots,
			inject: (names, callback) => {
				if (names.every((name) => ctx[name] !== void 0)) callback(ctx);
			},
			effect: (fn) => {
				const dispose = fn();
				if (typeof dispose === "function") disposers.push(dispose);
				return dispose;
			},
			...(localeService === void 0 ? {} : { locale: localeService }),
			...(sessionsService === void 0 ? {} : { sessions: sessionsService }),
			...(configState === void 0
				? {}
				: {
					configForms: {
						get: (entryId) => {
							configState.getCalls.push(entryId);
							return form;
						},
						whileServed: (names, register) => {
							configState.served.push(...names);
							return register(new Set(names));
						}
					}
				})
		};
		client.apply(ctx);
	});

	// `git: true` is the node half's "this is a repository" marker; a payload that
	// names `git` itself (e.g. { git: false }) wins, so non-repo cases are testable
	const payload = (data) => (data === void 0 ? void 0 : { git: true, ...data });
	/**
	 * Point the surfaces at a fixture. `data` is the ORDINARY status response and
	 * `detail` the payload a `detail=1` fetch would return — omitting `detail`
	 * leaves the lazy slot empty, which is the state of a chip nobody has hovered.
	 */
	const feed = (data, detail) => {
		injected.data = payload(data);
		injected.detail = detail === void 0 ? void 0 : payload(detail);
	};
	return {
		/** Test-only exports from the bundle: the request contract, not the DOM. */
		internals: client.__internals,
		/** Every module id the bundle required, in order. */
		required,
		/** Every slot the bundle registered, so a test can assert the seats. */
		slots: Object.keys(registered),
		/** The settings page, when the fake host supplied configForms. */
		settings: configState === void 0 ? void 0 : {
			form,
			mutations: configState.mutations,
			getCalls: configState.getCalls,
			served: configState.served,
			spec: registeredSpecs["settings.section"]
		},
		/** The boot diagnostics apply() emitted, one string per console.info call. */
		logs,
		/** Every status-slot fetch key the bundle asked for, in render order. */
		requests,
		/** Every /gh message sent through the sessions service. */
		prompts,
		/** Render the row's trailing token glyph; `props` adds kit. */
		rowToken(data, props) {
			feed(data);
			return capture(() => expand(registered["sidebar.session.row.trailing"]({ sessionId: "s-1", ...props })));
		},
		/** Render the session row's hover-card detail line (the glyph's explanation). */
		rowDetail(data, props) {
			feed(data);
			return capture(() => expand(registered["sidebar.session.row.hover"]({ sessionId: "s-1", ...props })));
		},
		/** Render the composer chip. */
		chip(data, detail, props = {}) {
			feed(data, detail);
			return capture(() => expand(registered["conversation.input.left"]({ sessionId: "s-1", ...props })));
		},
		/** The chip BEFORE expansion, so a test can see the hover wrappers themselves. */
		rawChip(data, detail, props = {}) {
			feed(data, detail);
			return capture(() => registered["conversation.input.left"]({ sessionId: "s-1", ...props }));
		},
		/** Render the order settings page the way the renderer binds its inject face. */
		section() {
			const spec = registeredSpecs["settings.section"];
			if (spec === void 0) throw new Error("the settings section is not registered");
			const injected = spec.inject();
			const hook = injected.hooks.gitBadgeOrderCard;
			const t = localeService === void 0 ? (key) => key : localeService.bind(spec.locale ?? "dsh-git-badge");
			const props = {
				...injected,
				useGitBadgeOrderCard: (select) => select(hook.getSnapshot()),
				t
			};
			return capture(() => expand(registered["settings.section"](props)));
		}
	};
}
