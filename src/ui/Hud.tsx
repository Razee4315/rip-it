import { audio } from "@/engine/audio/audio";
import { FABRICS } from "@/engine/cloth/fabrics";
import { PLACES } from "@/game/sandbox";
import type { HudState, LevelDef } from "@/game/types";
import {
	IconClock,
	IconPause,
	IconRestart,
	IconShield,
	IconSliders,
	IconSlowMo,
	IconSound,
	IconSoundOff,
	IconStar,
	IconSwatch,
	ObjectiveIcon,
} from "./icons";

type Props = {
	level: LevelDef;
	hud: HudState;
	muted: boolean;
	slowmo?: boolean;
	sheetOpen?: boolean;
	onPause: () => void;
	onRestart: () => void;
	onToggleMute: () => void;
	onSheet?: () => void;
	onToggleSlowmo?: () => void;
};

const ICON_MODIFIER: Partial<Record<LevelDef["objective"]["type"], string>> = {
	burn: "goal__icon--burn",
	protect: "goal__icon--protect",
	cutout: "goal__icon--cutout",
	mend: "goal__icon--mend",
	reveal: "goal__icon--reveal",
	sandbox: "goal__icon--sandbox",
};

/** Top bar while playing: symmetrical 3-column chrome for Campaign & Free Play Studio. */
export function Hud({
	level,
	hud,
	muted,
	slowmo = false,
	sheetOpen = false,
	onPause,
	onRestart,
	onToggleMute,
	onSheet,
	onToggleSlowmo,
}: Props) {
	const sandbox = level.objective.type === "sandbox";
	const fabricName = FABRICS[level.cloth.fabric].name;

	if (sandbox) {
		const placeName = PLACES.find((p) => p.id === level.env)?.name ?? "Studio";
		const pieces = Math.max(1, hud.pieces || 1);
		return (
			<header className={sheetOpen ? "hud hud--shifted" : "hud"}>
				<div className="hud__left">
					<button
						type="button"
						className="round"
						aria-label="Pause"
						title="Pause · Esc"
						onClick={onPause}
					>
						<IconPause size={21} />
					</button>
				</div>

				<div className="goalwrap">
					<button
						type="button"
						className="studio-pill"
						aria-label={`${fabricName} in ${placeName}, ${pieces} ${pieces === 1 ? "piece" : "pieces"}. Open studio settings`}
						aria-expanded={sheetOpen}
						title="Customize · S"
						onClick={onSheet}
					>
						<span className="studio-pill__icon" aria-hidden="true">
							<IconSwatch size={18} />
						</span>
						<span className="studio-pill__text">
							{fabricName}
							<span className="studio-pill__meta">· {placeName}</span>
						</span>
						<span className="studio-pill__count">
							{pieces} {pieces === 1 ? "piece" : "pieces"}
						</span>
					</button>
				</div>

				<div className="hud__side">
					{onToggleSlowmo && (
						<button
							type="button"
							className={`chip chip--toggle${slowmo ? " chip--active" : ""}`}
							aria-pressed={slowmo}
							aria-label="Toggle slow motion"
							title="Slow motion · Z"
							onClick={() => {
								audio.wake();
								audio.toggle(!slowmo);
								onToggleSlowmo();
							}}
						>
							<IconSlowMo size={17} active={slowmo} />
							<span>Slow</span>
						</button>
					)}
					<button
						type="button"
						className="round"
						aria-label="Fresh cloth"
						title="Fresh cloth · R"
						onClick={onRestart}
					>
						<IconRestart size={21} />
					</button>
					<button
						type="button"
						className={`round${sheetOpen ? " round--active" : ""}`}
						aria-label="Customize cloth and world"
						aria-pressed={sheetOpen}
						title="Customize · S"
						onClick={onSheet}
					>
						<IconSliders size={21} active={sheetOpen} />
					</button>
				</div>
			</header>
		);
	}

	const progress = Math.max(0, Math.min(1, hud.progress));
	const pct = Math.round(progress * 100);
	const done = progress >= 1;
	const lowTime = hud.timeLeft !== null && hud.timeLeft <= 5 && hud.started;
	const paceStars = hud.paceStars ?? 3;
	const iconMod = ICON_MODIFIER[level.objective.type];

	const guardMin = level.objective.type === "protect" ? level.objective.keep : 0.72;
	const guardLabel = level.objective.type === "protect" ? "Emblem" : "Shape";
	const guardLow = hud.guard >= 0 && hud.guard < guardMin + 0.06;

	return (
		<header className="hud">
			<div className="hud__left">
				<button
					type="button"
					className="round"
					aria-label="Pause"
					title="Pause · Esc"
					onClick={onPause}
				>
					<IconPause size={21} />
				</button>
				<button
					type="button"
					className="round"
					aria-label="Restart level"
					title="Restart · R"
					onClick={onRestart}
				>
					<IconRestart size={21} />
				</button>
			</div>

			<div className="goalwrap">
				<div className={`goal${done ? " goal--done" : ""}`} role="status" aria-live="polite">
					<span className={`goal__icon${iconMod ? ` ${iconMod}` : ""}`} aria-hidden="true">
						<ObjectiveIcon type={level.objective.type} size={19} active={done} />
					</span>
					<span className="goal__text">
						<span className="goal__top">
							<span className="goal__meta">
								{level.world}–{level.n} · {level.name}
								<span className="goal__fabric"> · {fabricName}</span>
							</span>
							<span className="pace" aria-label={`${paceStars} of 3 star pace`}>
								{[1, 2, 3].map((i) => {
									const alive = i <= paceStars;
									return (
										<span
											key={i}
											className={`pace__pip${alive ? "" : " pace__pip--lost"}`}
											aria-hidden="true"
										>
											<IconStar size={11} filled={alive} />
										</span>
									);
								})}
							</span>
						</span>
						<span className="goal__brief">{level.brief}</span>
					</span>
					<span className="goal__read">{hud.readout}</span>
					<span
						className="goal__bar"
						role="progressbar"
						tabIndex={-1}
						aria-label={level.brief}
						aria-valuenow={pct}
						aria-valuemin={0}
						aria-valuemax={100}
					>
						<span className="goal__fill" style={{ transform: `scaleX(${progress})` }} />
					</span>
				</div>

				{hud.guard >= 0 && (
					<div
						className={`guard${guardLow ? " guard--low" : ""}`}
						aria-label={`${guardLabel} integrity ${Math.round(hud.guard * 100)}%`}
					>
						<IconShield size={15} />
						<span className="guard__label">{guardLabel}</span>
						<span className="guard__track">
							<span
								className="guard__fill"
								style={{ transform: `scaleX(${Math.max(0, Math.min(1, hud.guard))})` }}
							/>
							<span
								className="guard__tick"
								style={{ left: `${Math.round(guardMin * 100)}%` }}
								aria-hidden="true"
							/>
						</span>
						<span className="guard__pct">{Math.round(hud.guard * 100)}%</span>
					</div>
				)}
			</div>

			<div className="hud__side">
				{hud.timeLeft !== null && (
					<span
						className={`chip chip--timer${lowTime ? " chip--warn" : ""}`}
						aria-label="Time left"
					>
						<IconClock size={16} />
						{hud.timeLeft.toFixed(hud.timeLeft < 10 ? 1 : 0)}
					</span>
				)}
				<button
					type="button"
					className="round"
					aria-label={muted ? "Unmute sound" : "Mute sound"}
					aria-pressed={muted}
					title={muted ? "Unmute · M" : "Mute · M"}
					onClick={() => {
						audio.wake();
						audio.toggle(muted);
						onToggleMute();
					}}
				>
					{muted ? <IconSoundOff size={20} /> : <IconSound size={20} />}
				</button>
			</div>
		</header>
	);
}
