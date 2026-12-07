/** Modal cards: briefing, pause, settings, win, lose, and desktop shortcuts. */
import { audio } from "@/engine/audio/audio";
import { FABRICS } from "@/engine/cloth/fabrics";
import { TOOLS } from "@/engine/tools";
import { DEFAULT_SAVE, type Settings } from "@/game/progress";
import type { LevelDef, LevelResult } from "@/game/types";
import { haptic } from "@/lib/haptics";
import { type KeyboardEvent, useEffect, useRef, useState } from "react";
import {
	IconAmbience,
	IconBack,
	IconCheck,
	IconCross,
	IconEyeSlash,
	IconGrid,
	IconHandHeart,
	IconHome,
	IconKeyboard,
	IconMonitor,
	IconMusic,
	IconNext,
	IconPlay,
	IconRefresh,
	IconRestart,
	IconSettings,
	IconSound,
	IconSoundOff,
	IconStar,
	IconTimer,
	IconTrophy,
	IconVibrate,
	ObjectiveIcon,
	ToolIcon,
} from "./icons";

function Stars3({ n, size = 14 }: { n: number; size?: number }) {
	return (
		<span className="rule__stars" aria-hidden="true">
			{[1, 2, 3].map((i) => (
				<IconStar key={i} size={size} filled={i <= n} className={i <= n ? "on" : undefined} />
			))}
		</span>
	);
}

function levelTag(level: LevelDef) {
	return level.world > 0 ? `Level ${level.world}–${level.n}` : "Free play";
}

function formatSentence(text: string): string {
	const trimmed = text.trim();
	if (!trimmed) return "";
	return /[.!?]$/.test(trimmed) ? trimmed : `${trimmed}.`;
}

// ── briefing ────────────────────────────────────────────────────
export function IntroCard({
	level,
	onStart,
	onBack,
}: {
	level: LevelDef;
	onStart: () => void;
	onBack?: () => void;
}) {
	const limited = level.limits ?? {};
	const fabric = FABRICS[level.cloth.fabric];
	return (
		<div className="scrim scrim--light">
			<div className="card" role="dialog" aria-modal="true" aria-labelledby="intro-title">
				{onBack && (
					<button
						type="button"
						className="round round--ghost card__back"
						aria-label="Back to levels"
						onClick={() => {
							audio.tap();
							onBack();
						}}
					>
						<IconBack size={21} />
					</button>
				)}
				<div
					className="eyebrow"
					style={{
						display: "inline-flex",
						alignItems: "center",
						justifyContent: "center",
						gap: 6,
					}}
				>
					<ObjectiveIcon type={level.objective.type} size={15} />
					<span>
						{levelTag(level)} · {fabric.name}
					</span>
				</div>
				<h2 className="card__title" id="intro-title">
					{level.name}
				</h2>
				<p className="card__sub">{level.brief}</p>
				<div className="kit" aria-label="Tools for this level">
					{level.tools.map((t) => {
						const l = limited[t];
						return (
							<span className="kit__tool" key={t} title={`${TOOLS[t].name} · ${TOOLS[t].hint}`}>
								<ToolIcon tool={t} size={22} />
								<span className="kit__name">{TOOLS[t].name}</span>
								{l !== undefined && (
									<span className="tool__left">{TOOLS[t].unit === "seconds" ? `${l}s` : l}</span>
								)}
							</span>
						);
					})}
				</div>
				<ul className="rules">
					<li className="rule">
						<Stars3 n={1} />
						<span className="rule__label">
							{level.timeLimit ? `Finish within ${level.timeLimit}s` : "Finish the level"}
						</span>
					</li>
					<li className="rule">
						<Stars3 n={2} />
						<span className="rule__label">{level.stars[0].label}</span>
					</li>
					<li className="rule">
						<Stars3 n={3} />
						<span className="rule__label">{level.stars[1].label}</span>
					</li>
				</ul>
				{level.tip && <p className="card__tip">{level.tip}</p>}
				<div className="card__actions">
					<button
						type="button"
						className="btn btn--primary btn--wide"
						data-autofocus=""
						onClick={onStart}
					>
						<IconPlay size={20} />
						Start
					</button>
				</div>
			</div>
		</div>
	);
}

// ── settings rows (shared by pause and the title screen) ────────
type SettingsProps = {
	settings: Settings;
	onSettings: (s: Settings) => void;
};

type SettingsTab = "Play" | "Audio" | "Graphics";
const SETTINGS_TABS: SettingsTab[] = ["Play", "Audio", "Graphics"];

export function SettingsRows({ settings, onSettings }: SettingsProps) {
	const [section, setSection] = useState<SettingsTab>("Play");
	const [confirmReset, setConfirmReset] = useState(false);
	const tabRefs = useRef<Partial<Record<SettingsTab, HTMLButtonElement | null>>>({});

	useEffect(() => {
		if (!confirmReset) return;
		const timer = setTimeout(() => setConfirmReset(false), 3000);
		return () => clearTimeout(timer);
	}, [confirmReset]);

	const onTabKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
		if (e.key !== "ArrowLeft" && e.key !== "ArrowRight" && e.key !== "Home" && e.key !== "End") {
			return;
		}
		e.preventDefault();
		const idx = SETTINGS_TABS.indexOf(section);
		let next = idx;
		if (e.key === "ArrowRight") next = (idx + 1) % SETTINGS_TABS.length;
		else if (e.key === "ArrowLeft") next = (idx - 1 + SETTINGS_TABS.length) % SETTINGS_TABS.length;
		else if (e.key === "Home") next = 0;
		else if (e.key === "End") next = SETTINGS_TABS.length - 1;
		const tab = SETTINGS_TABS[next];
		audio.wake();
		audio.tap();
		setSection(tab);
		tabRefs.current[tab]?.focus();
	};

	const toggleBool = (
		key: "haptics" | "gentleControls" | "reducedMotion" | "sound" | "ambience" | "music",
	) => {
		const nextVal = !settings[key];
		audio.wake();
		if (key === "sound") {
			onSettings({ ...settings, sound: nextVal });
			if (nextVal) audio.toggle(true);
		} else {
			audio.toggle(nextVal);
			onSettings({ ...settings, [key]: nextVal });
		}
	};

	const audioMuted = !settings.sound;

	return (
		<>
			<div
				className="settings-nav seg"
				role="tablist"
				aria-label="Settings category"
				onKeyDown={onTabKeyDown}
			>
				{SETTINGS_TABS.map((name) => {
					const active = section === name;
					return (
						<button
							type="button"
							key={name}
							ref={(el) => {
								tabRefs.current[name] = el;
							}}
							role="tab"
							id={`settings-tab-${name}`}
							aria-selected={active}
							aria-controls={`settings-panel-${name}`}
							tabIndex={active ? 0 : -1}
							onClick={() => {
								if (!active) {
									audio.wake();
									audio.tap();
									setSection(name);
								}
							}}
						>
							{name}
						</button>
					);
				})}
			</div>

			<div
				className="rows settings-panel"
				role="tabpanel"
				id={`settings-panel-${section}`}
				aria-labelledby={`settings-tab-${section}`}
			>
				{section === "Play" && (
					<>
						<div className="row">
							<span className="row__icon" aria-hidden="true">
								<IconVibrate size={18} />
							</span>
							<span className="row__label">Vibration</span>
							<button
								type="button"
								className="switch"
								role="switch"
								aria-checked={settings.haptics}
								aria-label="Vibration"
								onClick={() => toggleBool("haptics")}
							/>
						</div>
						<div className="row">
							<span className="row__icon" aria-hidden="true">
								<IconHandHeart size={18} />
							</span>
							<span className="row__label">Gentle controls</span>
							<button
								type="button"
								className="switch"
								role="switch"
								aria-checked={settings.gentleControls}
								aria-label="Gentle controls"
								onClick={() => toggleBool("gentleControls")}
							/>
						</div>
						<div className="row">
							<span className="row__icon" aria-hidden="true">
								<IconEyeSlash size={18} />
							</span>
							<span className="row__label">Reduce flashes &amp; motion</span>
							<button
								type="button"
								className="switch"
								role="switch"
								aria-checked={settings.reducedMotion}
								aria-label="Reduce flashes and motion"
								onClick={() => toggleBool("reducedMotion")}
							/>
						</div>
						<p className="settings-help">
							Hold to grab, then pull firmly to rip. Gentle controls allow a longer pull before
							tearing.
						</p>
					</>
				)}

				{section === "Audio" && (
					<>
						<div className="row">
							<span className="row__icon" aria-hidden="true">
								{settings.sound ? <IconSound size={18} /> : <IconSoundOff size={18} />}
							</span>
							<span className="row__label">Sound</span>
							<button
								type="button"
								className="switch"
								role="switch"
								aria-checked={settings.sound}
								aria-label="Sound"
								onClick={() => toggleBool("sound")}
							/>
						</div>
						<div className={`row${audioMuted ? " row--dim" : ""}`} aria-disabled={audioMuted}>
							<span className="row__icon" aria-hidden="true">
								<IconAmbience size={18} />
							</span>
							<span className="row__label">Ambient sounds</span>
							<button
								type="button"
								className="switch"
								role="switch"
								aria-checked={settings.ambience}
								aria-label="Ambient sounds"
								disabled={audioMuted}
								onClick={() => toggleBool("ambience")}
							/>
						</div>
						<div className={`row${audioMuted ? " row--dim" : ""}`} aria-disabled={audioMuted}>
							<span className="row__icon" aria-hidden="true">
								<IconMusic size={18} />
							</span>
							<span className="row__label">Music</span>
							<button
								type="button"
								className="switch"
								role="switch"
								aria-checked={settings.music}
								aria-label="Music"
								disabled={audioMuted}
								onClick={() => toggleBool("music")}
							/>
						</div>
						<label className={`volume-control${audioMuted ? " row--dim" : ""}`}>
							<span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
								{settings.sound ? <IconSound size={16} /> : <IconSoundOff size={16} />}
								Volume
							</span>
							<output>{Math.round(settings.volume * 100)}%</output>
							<input
								type="range"
								min="0"
								max="100"
								step="5"
								disabled={audioMuted}
								value={Math.round(settings.volume * 100)}
								onChange={(e) => onSettings({ ...settings, volume: Number(e.target.value) / 100 })}
							/>
						</label>
						<p className="settings-help">
							Music is optional. Keep it off to focus on the fabric and surrounding sounds.
						</p>
					</>
				)}

				{section === "Graphics" && (
					<>
						<span className="row__label">
							<IconMonitor size={18} />
							Quality
						</span>
						<div className="seg settings-quality" role="group" aria-label="Graphics quality">
							{(["auto", "low", "medium", "high"] as const).map((v) => (
								<button
									type="button"
									key={v}
									aria-pressed={settings.quality === v}
									onClick={() => {
										audio.wake();
										audio.tap();
										onSettings({ ...settings, quality: v });
									}}
								>
									{v === "medium" ? "Medium" : v[0].toUpperCase() + v.slice(1)}
								</button>
							))}
						</div>
						<p className="settings-help">
							Auto balances detail and smooth play for your device. Low reduces effects and saves
							battery.
						</p>
					</>
				)}
			</div>

			<button
				type="button"
				className="btn btn--small settings-reset"
				onClick={() => {
					audio.wake();
					audio.tap();
					if (!confirmReset) {
						setConfirmReset(true);
						return;
					}
					setConfirmReset(false);
					onSettings({ ...DEFAULT_SAVE.settings });
				}}
			>
				<IconRefresh size={15} />
				{confirmReset ? "Tap again to reset" : "Reset all settings"}
			</button>
		</>
	);
}

// ── pause ───────────────────────────────────────────────────────
type PauseProps = {
	onOpenSettings: () => void;
	onOpenShortcuts?: () => void;
	level: LevelDef;
	onResume: () => void;
	onRestart: () => void;
	onLevels: () => void;
	onHome: () => void;
};

export function PauseCard({
	level,
	onOpenSettings,
	onOpenShortcuts,
	onResume,
	onRestart,
	onLevels,
	onHome,
}: PauseProps) {
	const sandbox = level.objective.type === "sandbox";
	return (
		<div
			className="scrim"
			onClick={(e) => {
				if (e.target === e.currentTarget) onResume();
			}}
			onKeyDown={(e) => {
				if (e.key === "Escape") {
					e.stopPropagation();
					onResume();
				}
			}}
		>
			<div className="card" role="dialog" aria-modal="true" aria-labelledby="pause-title">
				<button
					type="button"
					className="round round--ghost card__close"
					aria-label="Resume game"
					onClick={onResume}
				>
					<IconCross size={20} />
				</button>
				<div className="eyebrow">
					{levelTag(level)} · {level.name}
				</div>
				<h2 className="card__title" id="pause-title">
					Paused
				</h2>
				<div className="card__actions" style={{ marginTop: 14 }}>
					<button type="button" className="btn btn--primary btn--wide" onClick={onResume}>
						<IconPlay size={20} />
						Resume
					</button>
				</div>
				<div className="card__actions" style={{ marginTop: 10 }}>
					<button
						type="button"
						className="btn btn--small"
						onClick={() => {
							audio.tap();
							onRestart();
						}}
					>
						<IconRestart size={18} />
						{sandbox ? "Fresh cloth" : "Restart"}
					</button>
					{!sandbox && (
						<button
							type="button"
							className="btn btn--small"
							onClick={() => {
								audio.tap();
								onLevels();
							}}
						>
							<IconGrid size={18} />
							Levels
						</button>
					)}
					<button
						type="button"
						className="btn btn--small"
						onClick={() => {
							audio.tap();
							onHome();
						}}
					>
						<IconHome size={18} />
						Home
					</button>
				</div>
				<button
					type="button"
					className="btn btn--wide pause-settings"
					onClick={() => {
						audio.tap();
						onOpenSettings();
					}}
				>
					<IconSettings size={18} />
					Settings
				</button>
				{onOpenShortcuts && (
					<button
						type="button"
						className="btn btn--small settings-reset"
						style={{ width: "100%", marginTop: 6 }}
						onClick={() => {
							audio.tap();
							onOpenShortcuts();
						}}
					>
						<IconKeyboard size={16} />
						Keyboard shortcuts
					</button>
				)}
			</div>
		</div>
	);
}

// ── settings modal ──────────────────────────────────────────────
export function SettingsCard({
	settings,
	onSettings,
	onClose,
}: SettingsProps & { onClose: () => void }) {
	const close = () => {
		audio.tap();
		onClose();
	};
	return (
		<div
			className="scrim"
			onClick={(e) => {
				if (e.target === e.currentTarget) close();
			}}
			onKeyDown={(e) => {
				if (e.key === "Escape") {
					e.stopPropagation();
					close();
				}
			}}
		>
			<div className="card" role="dialog" aria-modal="true" aria-labelledby="settings-title">
				<button
					type="button"
					className="round round--ghost card__close"
					aria-label="Close settings"
					onClick={close}
				>
					<IconCross size={20} />
				</button>
				<h2 className="card__title" id="settings-title">
					Settings
				</h2>
				<SettingsRows settings={settings} onSettings={onSettings} />
				<div className="card__actions">
					<button type="button" className="btn btn--primary btn--wide" onClick={close}>
						Done
					</button>
				</div>
			</div>
		</div>
	);
}

// ── win ─────────────────────────────────────────────────────────
type ResultProps = {
	level: LevelDef;
	result: LevelResult;
	prevBest?: number;
	haptics?: boolean;
	hasNext: boolean;
	onRetry: () => void;
	onLevels: () => void;
	onNext: () => void;
};

export function ResultCard({
	level,
	result,
	prevBest,
	haptics = false,
	hasNext,
	onRetry,
	onLevels,
	onNext,
}: ResultProps) {
	// Each star lands with its own chime and haptic pop.
	useEffect(() => {
		const timers: ReturnType<typeof setTimeout>[] = [];
		for (let i = 0; i < result.stars; i++) {
			timers.push(
				setTimeout(
					() => {
						audio.star(i);
						if (haptics) haptic(14 + i * 6, "medium");
					},
					350 + i * 320,
				),
			);
		}
		return () => timers.forEach(clearTimeout);
	}, [result, haptics]);

	const isNewBest = prevBest !== undefined && result.stats.time < prevBest;

	const rows = [
		{
			label: level.timeLimit ? `Finish within ${level.timeLimit}s` : "Finish the level",
			won: true,
		},
		{ label: level.stars[0].label, won: result.earned[1] },
		{ label: level.stars[1].label, won: result.earned[2] },
	];

	return (
		<div className="scrim scrim--light">
			<div className="card" role="dialog" aria-modal="true" aria-labelledby="result-title">
				<div className="eyebrow">
					{levelTag(level)} · {level.name}
				</div>
				<div className="stars" aria-label={`${result.stars} of 3 stars`}>
					{[0, 1, 2].map((i) => {
						const earned = i < result.stars;
						return (
							<IconStar
								key={i}
								size={i === 1 ? 72 : 58}
								filled={earned}
								className={`stars__star${earned ? " stars__star--on" : ""}`}
								style={{ animationDelay: `${0.35 + i * 0.32}s` }}
							/>
						);
					})}
				</div>
				{isNewBest && (
					<div className="result__best">
						<IconTrophy size={13} />
						New best!
					</div>
				)}
				<h2 className="card__title" id="result-title">
					{result.stars === 3 ? (
						<>
							Ripped <em>it!</em>
						</>
					) : (
						"Level clear"
					)}
				</h2>
				<div className="result__stats">
					<span className="result__stat">
						<IconTimer size={14} />
						<b>{result.stats.time.toFixed(1)}s</b>
					</span>
					{result.stats.strokes > 0 &&
					result.metricLabel !== "Cuts" &&
					result.metricLabel !== "Slashes" ? (
						<span className="result__stat">
							<b>{result.stats.strokes}</b> {result.stats.strokes === 1 ? "cut" : "cuts"}
						</span>
					) : result.stats.tears > 0 &&
						result.metricLabel !== "Cuts" &&
						result.metricLabel !== "Slashes" ? (
						<span className="result__stat">
							<b>{result.stats.tears}</b> {result.stats.tears === 1 ? "tear" : "tears"}
						</span>
					) : null}
					{result.metricLabel && result.metricValue && (
						<span className="result__stat">
							{result.metricLabel} <b>{result.metricValue}</b>
						</span>
					)}
				</div>
				<ul className="rules">
					{rows.map((r) => (
						<li className={`rule${r.won ? " rule--won" : ""}`} key={r.label}>
							<IconStar
								size={16}
								filled={r.won}
								className={r.won ? "on" : undefined}
								style={{ color: r.won ? "var(--gold)" : "var(--ink-500)" }}
							/>
							<span className="rule__label">{r.label}</span>
							<span className="rule__mark">
								{r.won ? <IconCheck size={18} /> : <IconCross size={18} />}
							</span>
						</li>
					))}
				</ul>
				<div className="card__actions">
					<button
						type="button"
						className="round"
						aria-label="Play again"
						onClick={() => {
							audio.tap();
							onRetry();
						}}
					>
						<IconRestart size={21} />
					</button>
					<button
						type="button"
						className="round"
						aria-label="All levels"
						onClick={() => {
							audio.tap();
							onLevels();
						}}
					>
						<IconGrid size={21} />
					</button>
					<button
						type="button"
						className="btn btn--primary"
						data-autofocus=""
						onClick={() => {
							audio.tap();
							if (hasNext) onNext();
							else onLevels();
						}}
					>
						{hasNext ? "Next" : "Levels"}
						<IconNext size={20} />
					</button>
				</div>
			</div>
		</div>
	);
}

// ── lose ────────────────────────────────────────────────────────
export function FailCard({
	level,
	reason,
	progress,
	onRetry,
	onLevels,
}: {
	level: LevelDef;
	reason: string;
	progress?: number;
	onRetry: () => void;
	onLevels: () => void;
}) {
	const pct = progress !== undefined ? Math.min(99, Math.max(0, Math.round(progress * 100))) : 0;
	return (
		<div className="scrim scrim--light">
			<div className="card" role="dialog" aria-modal="true" aria-labelledby="fail-title">
				<div className="eyebrow">
					{levelTag(level)} · {level.name}
				</div>
				<h2 className="card__title" id="fail-title">
					So close
				</h2>
				{pct > 0 && <div className="fail__progress">Reached {pct}%</div>}
				<p className="card__sub">{formatSentence(reason)}</p>
				{level.tip && <p className="card__tip">{level.tip}</p>}
				<div className="card__actions">
					<button
						type="button"
						className="round"
						aria-label="All levels"
						onClick={() => {
							audio.tap();
							onLevels();
						}}
					>
						<IconGrid size={21} />
					</button>
					<button
						type="button"
						className="btn btn--primary"
						data-autofocus=""
						onClick={() => {
							audio.tap();
							onRetry();
						}}
					>
						<IconRestart size={20} />
						Try again
					</button>
				</div>
			</div>
		</div>
	);
}

// ── desktop keyboard shortcuts cheat-sheet ──────────────────────
const SHORTCUT_ITEMS: { desc: string; keys: string[] }[] = [
	{ desc: "Select tool", keys: ["1", "–", "9"] },
	{ desc: "Cycle tool", keys: ["[", "]"] },
	{ desc: "Two-hand anchor (Hand)", keys: ["Right-Click", "Shift+Drag"] },
	{ desc: "Restart / Fresh cloth", keys: ["R"] },
	{ desc: "Pause / Resume", keys: ["Space", "P"] },
	{ desc: "Slow motion (Free play)", keys: ["Z"] },
	{ desc: "Studio drawer (Free play)", keys: ["S"] },
	{ desc: "Mute / Unmute audio", keys: ["M"] },
	{ desc: "Keyboard shortcuts", keys: ["?"] },
	{ desc: "Close / Back", keys: ["Esc"] },
];

export function ShortcutsCard({ onClose }: { onClose: () => void }) {
	const close = () => {
		audio.tap();
		onClose();
	};
	return (
		<div
			className="scrim"
			onClick={(e) => {
				if (e.target === e.currentTarget) close();
			}}
			onKeyDown={(e) => {
				if (e.key === "Escape") {
					e.stopPropagation();
					close();
				}
			}}
		>
			<div
				className="card card--wide"
				role="dialog"
				aria-modal="true"
				aria-labelledby="shortcuts-title"
			>
				<button
					type="button"
					className="round round--ghost card__close"
					aria-label="Close shortcuts"
					onClick={close}
				>
					<IconCross size={20} />
				</button>
				<div
					className="eyebrow"
					style={{
						display: "inline-flex",
						alignItems: "center",
						justifyContent: "center",
						gap: 6,
					}}
				>
					<IconKeyboard size={15} />
					<span>Desktop controls</span>
				</div>
				<h2 className="card__title" id="shortcuts-title">
					Shortcuts
				</h2>
				<div className="shortcuts__list">
					{SHORTCUT_ITEMS.map((item) => (
						<div className="shortcuts__row" key={item.desc}>
							<span className="shortcuts__desc">{item.desc}</span>
							<span className="shortcuts__keys">
								{item.keys.map((k) =>
									k === "–" ? (
										<span key={k} style={{ color: "var(--muted)", fontSize: 11 }}>
											–
										</span>
									) : (
										<kbd className="kbd" key={k}>
											{k}
										</kbd>
									),
								)}
							</span>
						</div>
					))}
				</div>
				<div className="card__actions">
					<button type="button" className="btn btn--primary btn--wide" onClick={close}>
						Got it
					</button>
				</div>
			</div>
		</div>
	);
}
