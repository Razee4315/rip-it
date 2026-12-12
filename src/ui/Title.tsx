import { audio } from "@/engine/audio/audio";
import { TOTAL_STARS } from "@/game/progress";
import {
	IconGrid,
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
			<h1 className="title__name">RIP IT!</h1>
			<div className="title__stars" aria-label={`${stars} of ${TOTAL_STARS} stars`}>
				<IconStar size={26} filled />
				<strong>{stars}</strong>
				<span>/ {TOTAL_STARS}</span>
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
					{muted ? <IconSoundOff size={25} weight="fill" /> : <IconSound size={25} weight="fill" />}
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
					<IconSettings size={27} weight="fill" />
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
					<svg
						viewBox="0 0 86 45"
						aria-hidden="true"
						fill="none"
						stroke="currentColor"
						strokeWidth="3.5"
						strokeLinecap="round"
						strokeLinejoin="round"
					>
						<path d="M79 37C46 43 41 17 54 17C70 17 54 53 9 7M9 7L10 24M9 7L26 9" />
					</svg>
					Pull to rip!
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
					<IconPlay size={32} />
					{fresh ? "Play" : `Continue ${resume}`}
				</button>
				<div className="title__modes">
					<button
						type="button"
						className="btn btn--small"
						onClick={() => {
							audio.wake();
							audio.tap();
							onLevels();
						}}
					>
						<IconGrid size={23} weight="fill" />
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
						<IconInfinity size={27} />
						Free play
					</button>
				</div>
			</div>
		</div>
	);
}
