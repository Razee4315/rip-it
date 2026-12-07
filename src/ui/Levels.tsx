import { audio } from "@/engine/audio/audio";
import { WORLDS, levelsOfWorld } from "@/game/levels";
import {
	type Save,
	TOTAL_STARS,
	WORLD_GATE,
	doneInWorld,
	isLevelOpen,
	isWorldOpen,
	resumeLevel,
	starsInWorld,
	totalStars,
} from "@/game/progress";
import type { LevelDef } from "@/game/types";
import { type CSSProperties, useEffect, useRef, useState } from "react";
import { Wordmark } from "./Wordmark";
import { IconBack, IconLock, IconStar, IconTimer, ObjectiveIcon } from "./icons";

type Props = {
	save: Save;
	onBack: () => void;
	onPick: (level: LevelDef) => void;
};

function formatBestTime(seconds: number): string {
	if (seconds < 60) return `${seconds.toFixed(1)}s`;
	const mins = Math.floor(seconds / 60);
	const secs = Math.floor(seconds % 60);
	return `${mins}:${secs.toString().padStart(2, "0")}`;
}

/** Four worlds, six levels each, with sticky World Jump navigation and persisted best times. */
export function Levels({ save, onBack, onPick }: Props) {
	const next = resumeLevel(save);
	const [activeWorld, setActiveWorld] = useState(next.world);
	const bodyRef = useRef<HTMLDivElement>(null);
	const worldRefs = useRef<Record<number, HTMLElement | null>>({});

	// Track which world card is currently near the top of the scroll container.
	useEffect(() => {
		const container = bodyRef.current;
		if (!container) return;
		const onScroll = () => {
			const top = container.getBoundingClientRect().top + 48;
			let current = WORLDS[0].n;
			for (const w of WORLDS) {
				const el = worldRefs.current[w.n];
				if (el && el.getBoundingClientRect().top <= top) {
					current = w.n;
				}
			}
			setActiveWorld(current);
		};
		container.addEventListener("scroll", onScroll, { passive: true });
		return () => container.removeEventListener("scroll", onScroll);
	}, []);

	const jumpToWorld = (n: number) => {
		audio.wake();
		audio.tap();
		setActiveWorld(n);
		worldRefs.current[n]?.scrollIntoView({ behavior: "smooth", block: "start" });
	};

	const starsTotal = totalStars(save);

	return (
		<div className="levels">
			<div className="levels__head">
				<button type="button" className="round" aria-label="Back" onClick={onBack}>
					<IconBack size={22} />
				</button>
				<h1>
					<Wordmark size={26} />
				</h1>
				<span className="chip chip--gold" aria-label={`${starsTotal} of ${TOTAL_STARS} stars`}>
					<IconStar size={16} filled />
					{starsTotal}
					<span style={{ color: "var(--muted)" }}>/ {TOTAL_STARS}</span>
				</span>

				<nav className="world-tabs" aria-label="Jump to world">
					{WORLDS.map((w) => {
						const open = isWorldOpen(save, w.n);
						const active = activeWorld === w.n;
						return (
							<button
								key={w.n}
								type="button"
								className={`world-tab${active ? " world-tab--active" : ""}${open ? "" : " world-tab--locked"}`}
								aria-current={active ? "true" : undefined}
								onClick={() => jumpToWorld(w.n)}
							>
								<span
									className="world-tab__dot"
									style={{ "--tab-hue": w.hue[0] } as CSSProperties}
									aria-hidden="true"
								/>
								<span>
									World {w.n} · {w.name}
								</span>
								{!open && <IconLock size={13} />}
							</button>
						);
					})}
				</nav>
			</div>

			<div className="levels__body" ref={bodyRef}>
				{WORLDS.map((w) => {
					const open = isWorldOpen(save, w.n);
					const prev = WORLDS[w.n - 2];
					const need = prev ? WORLD_GATE - doneInWorld(save, prev.n) : 0;
					return (
						<section
							key={w.n}
							id={`world-${w.n}`}
							ref={(el) => {
								worldRefs.current[w.n] = el;
							}}
							className={`world${open ? "" : " world--locked"}`}
							aria-label={`World ${w.n}: ${w.name}`}
						>
							<div
								className="world__art"
								style={{ "--h1": w.hue[0], "--h2": w.hue[1] } as CSSProperties}
							>
								<span className="world__num" aria-hidden="true">
									{w.n}
								</span>
								<div className="eyebrow" style={{ color: "rgba(255,255,255,.78)" }}>
									World {w.n}
								</div>
								<h2 className="world__name">{w.name}</h2>
								<p className="world__tag">{w.tagline}</p>
								{open && (
									<span className="world__stars">
										<IconStar size={14} filled />
										{starsInWorld(save, w.n)} / 18
									</span>
								)}
							</div>
							{open ? (
								<div className="world__grid">
									{levelsOfWorld(w.n).map((l) => {
										const stars = save.stars[l.id] ?? 0;
										const best = save.best[l.id];
										const can = isLevelOpen(save, l);
										const isNext = can && l.id === next.id && stars === 0;
										return (
											<button
												key={l.id}
												type="button"
												className={`tile${can ? "" : " tile--locked"}${isNext ? " tile--next" : ""}`}
												disabled={!can}
												aria-label={`Level ${l.world}-${l.n}, ${l.name}${
													can
														? `, ${stars} stars${best !== undefined ? `, best ${formatBestTime(best)}` : ""}`
														: ", locked"
												}`}
												onClick={() => onPick(l)}
											>
												{isNext && <span className="tile__next-badge">Next</span>}
												<span className="tile__obj" aria-hidden="true">
													<ObjectiveIcon type={l.objective.type} size={14} />
												</span>
												{can ? <span className="tile__n">{l.n}</span> : <IconLock size={26} />}
												<span className="tile__name">{l.name}</span>
												<span className="tile__stars" aria-hidden="true">
													{[1, 2, 3].map((i) => (
														<IconStar
															key={i}
															size={15}
															filled={i <= stars}
															className={i <= stars ? "on" : undefined}
														/>
													))}
												</span>
												{best !== undefined && (
													<span className="tile__best" aria-hidden="true">
														<IconTimer size={11} />
														{formatBestTime(best)}
													</span>
												)}
											</button>
										);
									})}
								</div>
							) : (
								<div className="world__lock">
									<IconLock size={22} />
									<span>
										Finish {need} more level{need === 1 ? "" : "s"} in {prev?.name} to open this
										world.
									</span>
								</div>
							)}
						</section>
					);
				})}
			</div>
		</div>
	);
}
