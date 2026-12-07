import { audio } from "@/engine/audio/audio";
import { TOTAL_STARS } from "@/game/progress";
import { Wordmark } from "./Wordmark";
import {
	IconGrid,
	IconHand,
	IconInfinity,
	IconPlay,
	IconRestart,
	IconSettings,
	IconSound,
	IconSoundOff,
	IconStar,
} from "./icons";

type Props = {
	stars: number;
	/** e.g. "1–3" — the level Play will open */
	resume: string;
	fresh: boolean;
	muted: boolean;
	/** True once the player has ripped the hanging title banner. */
	torn: boolean;
	/** True once the player has touched the banner (fades the drag cue). */
	touched: boolean;
	onPlay: () => void;
	onLevels: () => void;
	onSandbox: () => void;
	onSettings: () => void;
	onToggleMute: () => void;
	onRehang: () => void;
};

/** Front page. The logo itself hangs in the scene behind — and yes, it rips. */
export function Title({
	stars,
	resume,
	fresh,
	muted,
	torn,
	touched,
	onPlay,
	onLevels,
	onSandbox,
	onSettings,
	onToggleMute,
	onRehang,
}: Props) {
	return (
		<div className="title">
			<div
				style={{
					position: "absolute",
					top: "calc(18px + var(--safe-t))",
					left: "calc(18px + var(--safe-l))",
					pointerEvents: "none",
				}}
			>
				<Wordmark size={24} animated />
			</div>

			<div className="title__top">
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
					{muted ? <IconSoundOff size={21} /> : <IconSound size={21} />}
				</button>
				<button
					type="button"
					className="round"
					aria-label="Settings"
					title="Settings"
					onClick={() => {
						audio.wake();
						audio.tap();
						onSettings();
					}}
				>
					<IconSettings size={21} />
				</button>
			</div>

			{torn ? (
				<button
					type="button"
					className="title__rehang"
					onClick={() => {
						audio.wake();
						audio.tap();
						onRehang();
					}}
				>
					<IconRestart size={16} />
					Re-hang banner
				</button>
			) : (
				<span
					className={`title__hint${touched ? " title__hint--hidden" : ""}`}
					aria-hidden={touched}
				>
					<IconHand size={16} />
					Drag the banner to rip
				</span>
			)}

			<div className="title__main">
				<button
					type="button"
					className="btn btn--primary btn--big"
					onClick={() => {
						audio.wake();
						audio.tap();
						onPlay();
					}}
				>
					<IconPlay size={26} />
					{fresh ? "Play" : `Continue ${resume}`}
				</button>
				<div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
					<button
						type="button"
						className="btn btn--small"
						onClick={() => {
							audio.wake();
							audio.tap();
							onLevels();
						}}
					>
						<IconGrid size={18} />
						Levels
					</button>
					<button
						type="button"
						className="btn btn--small"
						onClick={() => {
							audio.wake();
							audio.tap();
							onSandbox();
						}}
					>
						<IconInfinity size={18} />
						Free play
					</button>
				</div>
			</div>

			<div className="title__foot">
				<span className="chip chip--gold" aria-label={`${stars} of ${TOTAL_STARS} stars`}>
					<IconStar size={16} filled />
					{stars}
					<span style={{ color: "var(--muted)" }}>/ {TOTAL_STARS}</span>
				</span>
			</div>

			<span className="title__ver">v{import.meta.env.VITE_APP_VERSION}</span>
		</div>
	);
}
