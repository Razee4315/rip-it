import { Game } from "@/engine/Game";
import { audio } from "@/engine/audio/audio";
import { ENVS, type EnvId } from "@/engine/gfx/environments";
import { ALL_TOOLS, TOOLS, type ToolId } from "@/engine/tools";
import { LEVELS, nextLevel } from "@/game/levels";
import {
	type Save,
	type Settings,
	isLevelOpen,
	loadSave,
	persist,
	resumeLevel,
	totalStars,
	withResult,
} from "@/game/progress";
import { DEFAULT_SANDBOX, type SandboxOpts, sandboxLevel, titleLevel } from "@/game/sandbox";
import type { HudState, LevelDef, LevelResult } from "@/game/types";
import {
	FailCard,
	IntroCard,
	PauseCard,
	ResultCard,
	SettingsCard,
	ShortcutsCard,
} from "@/ui/Cards";
import { Dock, type Toast } from "@/ui/Dock";
import { Hud } from "@/ui/Hud";
import { Levels } from "@/ui/Levels";
import { Reticle, type ReticleState } from "@/ui/Reticle";
import { DEFAULT_DIALS, type Dials, SandboxSheet } from "@/ui/Sandbox";
import { Title } from "@/ui/Title";
import { Wordmark } from "@/ui/Wordmark";
import { useDialog } from "@/ui/useDialog";
import { useCallback, useEffect, useRef, useState } from "react";

type Screen = "boot" | "title" | "levels" | "play";
type Modal = null | "intro" | "pause" | "result" | "fail" | "settings" | "shortcuts";

const BLANK_HUD: HudState = {
	progress: 0,
	readout: "",
	time: 0,
	timeLeft: null,
	left: {},
	guard: -1,
	fps: 60,
	started: false,
	pieces: 1,
	tears: 0,
	strain: 0,
	paceStars: 3,
};

/** Notch / gesture-bar insets, read from CSS so the 3D framing can respect them. */
function readSafeArea() {
	const d = document.createElement("div");
	d.style.cssText =
		"position:fixed;visibility:hidden;padding-top:env(safe-area-inset-top,0px);padding-bottom:env(safe-area-inset-bottom,0px)";
	document.body.appendChild(d);
	const cs = getComputedStyle(d);
	const out = {
		top: Number.parseFloat(cs.paddingTop) || 0,
		bottom: Number.parseFloat(cs.paddingBottom) || 0,
	};
	d.remove();
	return out;
}

/** Preload the UI and the type used by printed level goals. */
function fontsReady(): Promise<unknown> {
	if (!document.fonts?.load) return Promise.resolve();
	const wait = Promise.all([
		document.fonts.load('400 96px "Anton"'),
		document.fonts.load('400 44px "Lilita One"'),
		document.fonts.load('600 16px "Outfit Variable"'),
	]);
	const timeout = new Promise((r) => setTimeout(r, 1800));
	return Promise.race([wait, timeout]).catch(() => undefined);
}

function applyDialsToGame(g: Game, env: EnvId, d: Dials, applyZeroWind = true) {
	if (applyZeroWind || d.wind > 0) {
		const base = Math.abs(ENVS[env].wind[0]) || 0.1;
		const windMs = (d.wind / 100) * 5;
		g.setWindScale(windMs / base);
	}
	g.setWindDirection(d.windDir);
	g.setGravityScale(d.gravity);
	g.setStrengthScale(d.strength);
	g.setSlowmo(d.slowmo);
}

export default function App() {
	const canvasRef = useRef<HTMLCanvasElement>(null);
	const gameRef = useRef<Game | null>(null);
	const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
	const toastId = useRef(0);
	const transition = useRef(0);
	const reticlePending = useRef<ReticleState | null>(null);
	const reticleRaf = useRef<number | null>(null);
	const shortcutsReturn = useRef<Modal>(null);

	const [fatal, setFatal] = useState<string | null>(null);
	const [save, setSave] = useState<Save | null>(null);
	const [screen, setScreen] = useState<Screen>("boot");
	const [level, setLevel] = useState<LevelDef | null>(null);
	const [modal, setModal] = useState<Modal>(null);
	const [tool, setTool] = useState<ToolId>("hand");
	const [hud, setHud] = useState<HudState>(BLANK_HUD);
	const [reticle, setReticle] = useState<ReticleState | null>(null);
	const [result, setResult] = useState<LevelResult | null>(null);
	const [prevBest, setPrevBest] = useState<number | undefined>(undefined);
	const [failReason, setFailReason] = useState("");
	const [failProgress, setFailProgress] = useState(0);
	const [toast, setToast] = useState<Toast | null>(null);
	const [sandbox, setSandbox] = useState<SandboxOpts>(DEFAULT_SANDBOX);
	const [sheet, setSheet] = useState(false);
	const [dials, setDials] = useState<Dials>(DEFAULT_DIALS);
	const [view, setView] = useState({ w: window.innerWidth, h: window.innerHeight });

	const saveRef = useRef<Save | null>(save);
	saveRef.current = save;
	const hudRef = useRef<HudState>(hud);
	hudRef.current = hud;
	const dialsRef = useRef<Dials>(dials);
	dialsRef.current = dials;

	const isDesktopDrawer = view.w >= 900 || (view.h <= 480 && view.w >= 640);
	useDialog(modal ?? (sheet ? "sandbox" : null), {
		modeless: modal === null && sheet && isDesktopDrawer,
	});

	const showToast = useCallback((text: string, title?: string) => {
		if (toastTimer.current) clearTimeout(toastTimer.current);
		setToast({ id: ++toastId.current, text, title });
		toastTimer.current = setTimeout(() => setToast(null), 2800);
	}, []);

	// Sync reducedMotion preference to <html data-reduced-motion="..."> immediately.
	useEffect(() => {
		const rm = Boolean(save?.settings.reducedMotion);
		document.documentElement.dataset.reducedMotion = String(rm);
	}, [save?.settings.reducedMotion]);

	// ── boot: one engine for the life of the page ──
	useEffect(() => {
		const cv = canvasRef.current;
		if (!cv) return;
		let game: Game;
		try {
			game = new Game(cv);
		} catch (e) {
			setFatal(e instanceof Error ? e.message : String(e));
			return;
		}
		gameRef.current = game;
		const fit = () => {
			game.resize(window.innerWidth, window.innerHeight);
			setView({ w: window.innerWidth, h: window.innerHeight });
		};
		fit();
		window.addEventListener("resize", fit);
		let alive = true;
		void Promise.all([loadSave(), fontsReady()]).then(([s]) => {
			if (!alive) return;
			setSave(s);
			document.documentElement.dataset.reducedMotion = String(s.settings.reducedMotion);
			audio.configure(s.settings);
			game.setHaptics(s.settings.haptics);
			game.setControls(s.settings.gentleControls, s.settings.reducedMotion);
			game.setQuality(s.settings.quality);
			try {
				game.load(titleLevel());
				game.start();
				setScreen("title");
			} catch (e) {
				setFatal(e instanceof Error ? e.message : String(e));
			}
		});
		return () => {
			alive = false;
			transition.current++;
			if (toastTimer.current) clearTimeout(toastTimer.current);
			if (reticleRaf.current !== null) cancelAnimationFrame(reticleRaf.current);
			window.removeEventListener("resize", fit);
			game.dispose();
			audio.dispose();
			gameRef.current = null;
		};
	}, []);

	// ── engine → interface ──
	useEffect(() => {
		const g = gameRef.current;
		if (!g) return;
		g.cb = {
			onHud: setHud,
			onHint: (m) => showToast(m),
			onReticle: (r) => {
				reticlePending.current = r;
				if (reticleRaf.current !== null) return;
				reticleRaf.current = requestAnimationFrame(() => {
					reticleRaf.current = null;
					setReticle(reticlePending.current);
				});
			},
			onToolAutoSwitch: (nextTool) => {
				setTool(nextTool);
				showToast(`Switched to ${TOOLS[nextTool].name}`);
			},
			onComplete: (r) => {
				setPrevBest(saveRef.current?.best[r.levelId]);
				setResult(r);
				setModal("result");
				setSave((prev) => {
					if (!prev) return prev;
					const next = withResult(prev, r);
					persist(next);
					return next;
				});
			},
			onFail: (reason) => {
				setFailProgress(hudRef.current.progress);
				setFailReason(reason);
				setModal("fail");
			},
		};
	}, [showToast]);

	// Keep the Sandbox drawer LIVE & unpaused; pause only for blocking modals or Levels screen.
	useEffect(() => {
		gameRef.current?.setPaused(modal !== null || screen === "levels");
	}, [modal, screen]);

	// ── keep the cloth framed between the top bar and the dock (decoupled from transient hint pill) ──
	const toolCount = level?.tools.length ?? 1;
	useEffect(() => {
		const g = gameRef.current;
		if (!g || screen === "boot") return;
		const safe = readSafeArea();
		const update = () => {
			if (screen === "play") {
				const top = document.querySelector(".hud")?.getBoundingClientRect().bottom ?? 66 + safe.top;
				const bottom = document.querySelector(".dock__row")?.getBoundingClientRect().top;
				const right =
					document.querySelector(".dock--shifted")?.getBoundingClientRect().right ?? view.w;
				g.setInsets(
					top + 12,
					bottom === undefined ? 100 + safe.bottom : view.h - bottom + 12,
					view.w - right,
				);
			} else {
				const top = document.querySelector(".title__main")?.getBoundingClientRect().top;
				const margin = Math.min(80, view.h * 0.075);
				g.setInsets(
					margin + safe.top,
					top === undefined ? view.h * 0.4 : view.h - top + margin * 0.55,
				);
			}
		};
		update();
		const observer = new ResizeObserver(update);
		for (const el of document.querySelectorAll(".hud, .dock, .dock__row, .title__main"))
			observer.observe(el);
		return () => observer.disconnect();
	}, [screen, view, toolCount, sheet]);

	// ── moving between screens ──
	const enter = useCallback(
		async (lv: LevelDef, intro: boolean, keepSheet = false, preserveDials = false) => {
			const g = gameRef.current;
			if (!g) return;
			setModal(null);
			setToast(null);
			if (!keepSheet) setSheet(false);
			const request = ++transition.current;
			g.setPaused(true);
			await g.fadeOut();
			if (request !== transition.current || gameRef.current !== g) return;
			g.setPaused(false);
			g.setSlowmo(false);
			g.setGravityScale(1);
			g.setWindDirection(null);
			g.setStrengthScale(1);
			g.load(lv);
			if (preserveDials && lv.objective.type === "sandbox") {
				applyDialsToGame(g, lv.env, dialsRef.current, false);
			} else {
				dialsRef.current = DEFAULT_DIALS;
				setDials(DEFAULT_DIALS);
			}
			g.setPaused(intro);
			setLevel(lv);
			setTool(g.tool);
			setResult(null);
			setPrevBest(undefined);
			setScreen("play");
			setModal(intro ? "intro" : null);
		},
		[],
	);

	const goTitle = useCallback(async () => {
		const g = gameRef.current;
		if (!g) return;
		setModal(null);
		setSheet(false);
		setToast(null);
		const request = ++transition.current;
		g.setPaused(true);
		await g.fadeOut();
		if (request !== transition.current || gameRef.current !== g) return;
		g.setPaused(false);
		g.setSlowmo(false);
		g.setGravityScale(1);
		g.setWindDirection(null);
		g.setStrengthScale(1);
		g.load(titleLevel());
		setHud(BLANK_HUD);
		setLevel(null);
		setTool(g.tool);
		setScreen("title");
	}, []);

	const rehangTitle = useCallback(() => {
		const g = gameRef.current;
		if (!g) return;
		audio.swish();
		g.load(titleLevel());
		setHud(BLANK_HUD);
	}, []);

	const pickTool = useCallback((t: ToolId) => {
		audio.wake();
		gameRef.current?.setTool(t);
		setTool(t);
	}, []);

	const pause = useCallback(() => {
		audio.tap();
		gameRef.current?.setPaused(true);
		setSheet(false);
		setModal("pause");
	}, []);

	const resume = useCallback(() => {
		audio.tap();
		gameRef.current?.setPaused(false);
		setModal(null);
	}, []);

	const changeSettings = useCallback((s: Settings) => {
		audio.wake();
		audio.configure(s);
		gameRef.current?.setHaptics(s.haptics);
		gameRef.current?.setControls(s.gentleControls, s.reducedMotion);
		gameRef.current?.setQuality(s.quality);
		setSave((prev) => {
			if (!prev) return prev;
			const next = { ...prev, settings: s };
			persist(next);
			return next;
		});
	}, []);

	const toggleMute = useCallback(
		(announce = false) => {
			const cur = saveRef.current;
			if (!cur) return;
			const nextSound = !cur.settings.sound;
			changeSettings({ ...cur.settings, sound: nextSound });
			if (nextSound) audio.toggle(true);
			if (announce) showToast(nextSound ? "Audio on" : "Audio muted");
		},
		[changeSettings, showToast],
	);

	const changeSandbox = useCallback(
		(o: SandboxOpts) => {
			setSandbox(o);
			void enter(sandboxLevel(o), false, true, true);
		},
		[enter],
	);

	const changeDials = useCallback(
		(d: Dials) => {
			const g = gameRef.current;
			dialsRef.current = d;
			setDials(d);
			if (!g || !level) return;
			applyDialsToGame(g, level.env, d);
		},
		[level],
	);

	const applyPreset = useCallback(
		(o: SandboxOpts, d: Dials) => {
			setSandbox(o);
			dialsRef.current = d;
			setDials(d);
			void enter(sandboxLevel(o), false, true, true);
		},
		[enter],
	);

	const unpinAll = useCallback(() => {
		gameRef.current?.unpinAll();
		audio.swish();
		showToast("All pins released");
	}, [showToast]);

	const upcoming = level ? nextLevel(level.id) : undefined;
	const hasNext = !!upcoming && !!save && isLevelOpen(save, upcoming);

	// ── keyboard (desktop) ──
	useEffect(() => {
		const onKey = (e: KeyboardEvent) => {
			if (e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;

			if (e.key === "Escape") {
				if (modal === "shortcuts") {
					audio.tap();
					setModal(shortcutsReturn.current);
					shortcutsReturn.current = null;
				} else if (modal === "settings") {
					audio.tap();
					setModal(screen === "play" ? "pause" : null);
				} else if (modal === "pause") {
					resume();
				} else if (modal === "intro") {
					audio.tap();
					setModal(null);
					setScreen("levels");
				} else if (sheet) {
					audio.tap();
					setSheet(false);
				} else if (screen === "play" && modal === null) {
					pause();
				} else if (screen === "levels") {
					audio.tap();
					if (level) void goTitle();
					else setScreen("title");
				}
				return;
			}

			if (
				e.target instanceof HTMLElement &&
				e.target.matches("input, select, textarea, [contenteditable]")
			) {
				return;
			}

			// Global mute toggle
			if (e.key === "m" || e.key === "M") {
				toggleMute(true);
				return;
			}

			// Desktop shortcuts cheat-sheet
			if (e.key === "?") {
				if (modal === "shortcuts") {
					audio.tap();
					setModal(shortcutsReturn.current);
					shortcutsReturn.current = null;
				} else if (modal === null || modal === "pause") {
					audio.tap();
					shortcutsReturn.current = modal;
					setModal("shortcuts");
				}
				return;
			}

			if (screen !== "play" || !level) return;

			const isInteractiveFocus =
				e.target instanceof HTMLElement &&
				Boolean(e.target.closest('button, a, [role="button"], [role="tab"], [role="switch"]'));

			// Modal primary actions (never hijack when a specific button/control is focused)
			if (!isInteractiveFocus && modal === "intro" && (e.key === "Enter" || e.key === " ")) {
				e.preventDefault();
				audio.wake();
				audio.tap();
				setModal(null);
				return;
			}
			if (!isInteractiveFocus && modal === "result" && e.key === "Enter") {
				e.preventDefault();
				audio.tap();
				if (hasNext && upcoming) void enter(upcoming, true);
				else {
					setModal(null);
					setScreen("levels");
				}
				return;
			}
			if (!isInteractiveFocus && modal === "fail" && e.key === "Enter") {
				e.preventDefault();
				audio.tap();
				void enter(level, false);
				return;
			}
			if (
				modal === "pause" &&
				(e.key === "p" || e.key === "P" || (!isInteractiveFocus && e.key === " "))
			) {
				e.preventDefault();
				resume();
				return;
			}
			if (modal !== null) return;

			const isSandbox = level.objective.type === "sandbox";

			// Sandbox quick drawer toggle (works even when drawer is open!)
			if ((e.key === "s" || e.key === "S") && isSandbox) {
				audio.tap();
				setSheet((v) => !v);
				return;
			}

			// Sandbox slow-motion toggle
			if ((e.key === "z" || e.key === "Z") && isSandbox) {
				const nextSlow = !dialsRef.current.slowmo;
				audio.wake();
				audio.toggle(nextSlow);
				changeDials({ ...dialsRef.current, slowmo: nextSlow });
				showToast(nextSlow ? "Slow motion on" : "Normal speed");
				return;
			}

			// Pause shortcut
			if (e.key === "p" || e.key === "P" || (!isInteractiveFocus && e.key === " ")) {
				e.preventDefault();
				pause();
				return;
			}

			// Tool number keys (1–9)
			const byKey = ALL_TOOLS.find((id) => TOOLS[id].key === e.key);
			if (byKey && level.tools.includes(byKey)) {
				const rem = hudRef.current.left[byKey];
				if (rem === undefined || rem > 0) {
					audio.wake();
					audio.tap();
					pickTool(byKey);
				}
				return;
			}

			// Cycle available tools ([ / ])
			if (e.key === "[" || e.key === "]") {
				const avail = level.tools.filter((id) => {
					const rem = hudRef.current.left[id];
					return rem === undefined || rem > 0;
				});
				if (avail.length > 1) {
					const idx = avail.indexOf(tool);
					const step = e.key === "]" ? 1 : -1;
					const nextTool = avail[(idx + step + avail.length) % avail.length];
					audio.wake();
					audio.tap();
					pickTool(nextTool);
				}
				return;
			}

			// Restart / Fresh cloth
			if (e.key === "r" || e.key === "R") {
				audio.tap();
				if (isSandbox) {
					void enter(sandboxLevel(sandbox), false, sheet, true);
					showToast("Fresh cloth");
				} else {
					void enter(level, false);
				}
			}
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [
		screen,
		modal,
		sheet,
		level,
		tool,
		sandbox,
		hasNext,
		upcoming,
		pause,
		resume,
		pickTool,
		enter,
		goTitle,
		toggleMute,
		changeDials,
		showToast,
	]);

	// ── render ──
	if (fatal) {
		return (
			<div className="app">
				<div className="fatal">
					<div>
						<h1>Can't start</h1>
						<p>RIP IT! needs WebGL 2 graphics, which this device or browser didn't provide.</p>
						<p style={{ fontSize: 12, opacity: 0.6 }}>{fatal}</p>
					</div>
				</div>
			</div>
		);
	}

	const resumeAt = save ? resumeLevel(save) : LEVELS[0];
	const muted = save ? !save.settings.sound : false;
	const reducedMotion = Boolean(save?.settings.reducedMotion);
	const showReticle =
		(screen === "play" || screen === "title") && modal === null && (!sheet || isDesktopDrawer);
	const titleTorn = screen === "title" && (hud.tears > 0 || hud.pieces > 1);
	const titleTouched = screen === "title" && (hud.started || titleTorn);

	return (
		<div className="app" data-reduced-motion={reducedMotion ? "true" : undefined}>
			{screen === "boot" && (
				<div className="boot" role="status" aria-live="polite">
					<Wordmark size={48} animated />
					<div className="boot__stitch" aria-hidden="true" />
					<p className="boot__caption">Preparing your cloth…</p>
				</div>
			)}

			<canvas
				ref={canvasRef}
				className={`app__canvas${showReticle && reticle?.visible ? " app__canvas--reticle" : ""}`}
				data-tool={tool}
				aria-label="Interactive cloth. Choose a tool, then drag or hold on the fabric."
			/>

			<Reticle state={showReticle ? reticle : null} />

			{screen === "title" && save && (
				<div className="layer">
					<Title
						stars={totalStars(save)}
						resume={`${resumeAt.world}–${resumeAt.n}`}
						fresh={totalStars(save) === 0}
						muted={muted}
						torn={titleTorn}
						touched={titleTouched}
						onPlay={() => {
							audio.swish();
							void enter(resumeAt, true);
						}}
						onLevels={() => {
							setScreen("levels");
						}}
						onSandbox={() => {
							audio.swish();
							void enter(sandboxLevel(sandbox), false);
						}}
						onSettings={() => {
							setModal("settings");
						}}
						onToggleMute={() => toggleMute(false)}
						onRehang={rehangTitle}
					/>
				</div>
			)}

			{screen === "levels" && save && (
				<div className="layer">
					<Levels
						save={save}
						onBack={() => {
							audio.tap();
							if (level) void goTitle();
							else setScreen("title");
						}}
						onPick={(l) => {
							audio.swish();
							void enter(l, true);
						}}
					/>
				</div>
			)}

			{screen === "play" && level && (
				<div className="layer">
					<Hud
						level={level}
						hud={hud}
						muted={muted}
						slowmo={dials.slowmo}
						sheetOpen={sheet}
						onPause={pause}
						onRestart={() => {
							audio.tap();
							if (level.objective.type === "sandbox") {
								void enter(sandboxLevel(sandbox), false, sheet, true);
							} else {
								void enter(level, false);
							}
						}}
						onToggleMute={() => toggleMute(false)}
						onSheet={() => {
							audio.tap();
							setSheet((v) => !v);
						}}
						onToggleSlowmo={() => {
							const nextSlow = !dialsRef.current.slowmo;
							changeDials({ ...dialsRef.current, slowmo: nextSlow });
						}}
					/>
					{(!sheet || isDesktopDrawer) && (
						<Dock
							tools={level.tools}
							tool={tool}
							left={hud.left}
							limits={level.limits}
							toast={toast}
							haptics={save?.settings.haptics}
							shifted={sheet && isDesktopDrawer}
							onTool={pickTool}
						/>
					)}
					{sheet && level.objective.type === "sandbox" && (
						<SandboxSheet
							opts={sandbox}
							dials={dials}
							modeless={isDesktopDrawer}
							onOpts={changeSandbox}
							onDials={changeDials}
							onPreset={applyPreset}
							onUnpinAll={unpinAll}
							onFresh={() => {
								audio.swish();
								void enter(sandboxLevel(sandbox), false, true, true);
							}}
							onClose={() => setSheet(false)}
						/>
					)}
				</div>
			)}

			{save && (
				<div className="layer">
					{modal === "intro" && level && (
						<IntroCard
							level={level}
							onStart={() => {
								audio.wake();
								audio.tap();
								setModal(null);
							}}
							onBack={() => {
								setModal(null);
								setScreen("levels");
							}}
						/>
					)}
					{modal === "pause" && level && (
						<PauseCard
							level={level}
							onOpenSettings={() => setModal("settings")}
							onOpenShortcuts={
								isDesktopDrawer
									? () => {
											shortcutsReturn.current = "pause";
											setModal("shortcuts");
										}
									: undefined
							}
							onResume={resume}
							onRestart={() => {
								if (level.objective.type === "sandbox") {
									void enter(sandboxLevel(sandbox), false, false, true);
								} else {
									void enter(level, false);
								}
							}}
							onLevels={() => {
								setModal(null);
								setScreen("levels");
							}}
							onHome={() => void goTitle()}
						/>
					)}
					{modal === "settings" && (
						<SettingsCard
							settings={save.settings}
							onSettings={changeSettings}
							onClose={() => setModal(screen === "play" ? "pause" : null)}
						/>
					)}
					{modal === "shortcuts" && (
						<ShortcutsCard
							onClose={() => {
								setModal(shortcutsReturn.current);
								shortcutsReturn.current = null;
							}}
						/>
					)}
					{modal === "result" && level && result && (
						<ResultCard
							level={level}
							result={result}
							prevBest={prevBest}
							haptics={save.settings.haptics}
							hasNext={hasNext}
							onRetry={() => void enter(level, false)}
							onLevels={() => {
								setModal(null);
								setScreen("levels");
							}}
							onNext={() => {
								if (upcoming) void enter(upcoming, true);
							}}
						/>
					)}
					{modal === "fail" && level && (
						<FailCard
							level={level}
							reason={failReason}
							progress={failProgress}
							onRetry={() => void enter(level, false)}
							onLevels={() => {
								setModal(null);
								setScreen("levels");
							}}
						/>
					)}
				</div>
			)}
		</div>
	);
}
