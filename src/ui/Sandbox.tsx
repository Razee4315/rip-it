import { audio } from "@/engine/audio/audio";
import { FABRICS, FABRIC_ORDER, type FabricId } from "@/engine/cloth/fabrics";
import type { EnvId } from "@/engine/gfx/environments";
import {
	DYES,
	DYE_NAMES,
	MOUNTS,
	type MountId,
	PLACES,
	SANDBOX_PRESETS,
	type SandboxOpts,
	type SandboxPreset,
	type SandboxPrint,
} from "@/game/sandbox";
import { type KeyboardEvent, useRef, useState } from "react";
import {
	IconCheck,
	IconCompass,
	IconCross,
	IconGauge,
	IconGravity,
	IconHanger,
	IconNatural,
	IconPalette,
	IconPin,
	IconRestart,
	IconShuffle,
	IconSlowMo,
	IconSparkles,
	IconSwatch,
	IconUnpin,
	IconWind,
} from "./icons";

export type Dials = {
	/** 0..100 wind strength percentage (100 = 5.0 m/s) */
	wind: number;
	/** Wind direction in degrees, or null for Auto */
	windDir: number | null;
	/** Gravity multiplier (0..2) */
	gravity: number;
	/** Tear strength multiplier (0.4..2.0) */
	strength: number;
	slowmo: boolean;
};

export const DEFAULT_DIALS: Dials = {
	wind: 0,
	windDir: null,
	gravity: 1,
	strength: 1,
	slowmo: false,
};

type Props = {
	opts: SandboxOpts;
	dials: Dials;
	modeless?: boolean;
	onOpts: (o: SandboxOpts) => void;
	onDials: (d: Dials) => void;
	onPreset: (opts: SandboxOpts, dials: Dials) => void;
	onUnpinAll: () => void;
	onFresh: () => void;
	onClose: () => void;
};

type TabId = "cloth" | "stage" | "physics";

const TABS: { id: TabId; label: string }[] = [
	{ id: "cloth", label: "Cloth" },
	{ id: "stage", label: "Stage" },
	{ id: "physics", label: "Physics" },
];

const FABRIC_TAGS: Record<FabricId, string> = {
	cotton: "Balanced",
	linen: "Crisp runs",
	silk: "Featherlight",
	velvet: "Plush heavy",
	denim: "Heavy twill",
	burlap: "Fast burn",
	leather: "Tough hide",
	latex: "Stretchy snap",
	paper: "Sharp rip",
	mail: "Steel rings",
};

const PRINTS: { id: SandboxPrint; label: string }[] = [
	{ id: "default", label: "Default" },
	{ id: "plain", label: "Plain" },
	{ id: "gingham", label: "Gingham" },
	{ id: "stripes", label: "Stripes" },
	{ id: "ruled", label: "Ruled" },
	{ id: "heart", label: "Heart" },
	{ id: "star", label: "Star" },
];

const ENV_DOTS: Record<EnvId, string> = {
	studio: "#746b8c",
	backyard: "#56b868",
	theatre: "#c9243a",
	forge: "#f06824",
	dojo: "#d9a966",
};

const WIND_DIRS: { deg: number | null; label: string }[] = [
	{ deg: null, label: "Auto" },
	{ deg: 0, label: "→ Right" },
	{ deg: 45, label: "↘ Front-R" },
	{ deg: 90, label: "⊙ Front" },
	{ deg: 180, label: "← Left" },
];

const GRAVITY_PRESETS: { value: number; label: string }[] = [
	{ value: 0, label: "Zero-G 0×" },
	{ value: 0.25, label: "Moon 0.25×" },
	{ value: 1, label: "Earth 1×" },
	{ value: 1.8, label: "Heavy 1.8×" },
];

const PIN_MOUNTS = new Set<MountId>(["corners", "line"]);

function normalizePresetWind(wind?: number): number {
	if (wind === undefined || wind <= 0) return 0;
	// Accept either m/s (0..5) or percentage (0..100) cleanly.
	return wind <= 5 ? Math.round((wind / 5) * 100) : Math.min(100, Math.round(wind));
}

function strengthTag(scale: number): string {
	if (scale <= 0.6) return "Fragile — tears like tissue";
	if (scale <= 0.85) return "Delicate — rips with a light tug";
	if (scale >= 1.6) return "Iron — reinforced tough weave";
	if (scale >= 1.2) return "Sturdy — takes a strong pull";
	return "Normal — natural fabric strength";
}

function isLightHex(hex: string): boolean {
	return hex.toLowerCase() === "#f3efe6" || hex.toLowerCase() === "#f2a81d";
}

function matchesPreset(opts: SandboxOpts, preset: SandboxPreset): boolean {
	return (
		opts.fabric === preset.opts.fabric &&
		opts.env === preset.opts.env &&
		opts.mount === preset.opts.mount &&
		opts.dye === preset.opts.dye &&
		(opts.print ?? "default") === (preset.opts.print ?? "default")
	);
}

/** Live unpaused Free Play Studio drawer: Cloth, Stage & Physics. */
export function SandboxSheet({
	opts,
	dials,
	modeless = false,
	onOpts,
	onDials,
	onPreset,
	onUnpinAll,
	onFresh,
	onClose,
}: Props) {
	const [tab, setTab] = useState<TabId>("cloth");
	const tabRefs = useRef<Partial<Record<TabId, HTMLButtonElement | null>>>({});

	const activePrint: SandboxPrint = opts.print ?? "default";

	const onTabKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
		if (e.key !== "ArrowLeft" && e.key !== "ArrowRight" && e.key !== "Home" && e.key !== "End") {
			return;
		}
		e.preventDefault();
		const idx = TABS.findIndex((t) => t.id === tab);
		let nextIdx = idx;
		if (e.key === "ArrowRight") nextIdx = (idx + 1) % TABS.length;
		else if (e.key === "ArrowLeft") nextIdx = (idx - 1 + TABS.length) % TABS.length;
		else if (e.key === "Home") nextIdx = 0;
		else if (e.key === "End") nextIdx = TABS.length - 1;
		const nextTab = TABS[nextIdx].id;
		audio.wake();
		audio.tap();
		setTab(nextTab);
		tabRefs.current[nextTab]?.focus();
	};

	const applyPreset = (preset: SandboxPreset) => {
		audio.wake();
		audio.tap();
		const nextDials: Dials = {
			wind: normalizePresetWind(preset.wind),
			windDir: null,
			gravity: preset.gravity ?? 1,
			strength: preset.strength ?? 1,
			slowmo: false,
		};
		onPreset({ ...preset.opts }, nextDials);
	};

	const randomize = () => {
		audio.wake();
		audio.tap();
		const fabric = FABRIC_ORDER[Math.floor(Math.random() * FABRIC_ORDER.length)];
		const dye = DYES[Math.floor(Math.random() * DYES.length)];
		const mount = MOUNTS[Math.floor(Math.random() * MOUNTS.length)].id;
		const env = PLACES[Math.floor(Math.random() * PLACES.length)].id;
		const print = PRINTS[Math.floor(Math.random() * PRINTS.length)].id;
		onOpts({ fabric, dye, mount, env, print });
	};

	return (
		<>
			<div
				className="sheet-scrim"
				aria-hidden="true"
				onPointerDown={() => {
					audio.tap();
					onClose();
				}}
			/>
			<div
				className="sheet"
				role="dialog"
				aria-modal={modeless ? undefined : true}
				aria-labelledby="sandbox-title"
			>
				<div className="sheet__grab" aria-hidden="true" />
				<div className="sheet__head">
					<h2 id="sandbox-title">Free play</h2>
					<button
						type="button"
						className="btn btn--small btn--primary"
						onClick={() => {
							audio.wake();
							onFresh();
						}}
					>
						<IconRestart size={17} />
						Fresh
					</button>
					<button
						type="button"
						className="round round--ghost"
						aria-label="Close studio drawer"
						onClick={() => {
							audio.tap();
							onClose();
						}}
					>
						<IconCross size={20} />
					</button>
				</div>

				<div
					className="sheet__tabs"
					role="tablist"
					aria-label="Free play sections"
					onKeyDown={onTabKeyDown}
				>
					{TABS.map((t) => {
						const active = tab === t.id;
						return (
							<button
								key={t.id}
								ref={(el) => {
									tabRefs.current[t.id] = el;
								}}
								type="button"
								role="tab"
								id={`sandbox-tab-${t.id}`}
								aria-selected={active}
								aria-controls={`sandbox-panel-${t.id}`}
								tabIndex={active ? 0 : -1}
								className={`sheet__tab${active ? " sheet__tab--active" : ""}`}
								onClick={() => {
									if (!active) {
										audio.wake();
										audio.tap();
										setTab(t.id);
									}
								}}
							>
								{t.id === "cloth" && <IconSwatch size={16} />}
								{t.id === "stage" && <IconCompass size={16} />}
								{t.id === "physics" && <IconWind size={16} />}
								{t.label}
							</button>
						);
					})}
				</div>

				<div
					className="sheet__body"
					role="tabpanel"
					id={`sandbox-panel-${tab}`}
					aria-labelledby={`sandbox-tab-${tab}`}
				>
					{tab === "cloth" && (
						<>
							{SANDBOX_PRESETS.length > 0 && (
								<section className="group">
									<div className="group__head">
										<IconSparkles size={15} />
										<h3 className="eyebrow">Presets</h3>
									</div>
									<div className="presets">
										{SANDBOX_PRESETS.map((p) => (
											<button
												key={p.id}
												type="button"
												className="pill"
												aria-pressed={matchesPreset(opts, p)}
												onClick={() => applyPreset(p)}
											>
												{p.name}
											</button>
										))}
									</div>
								</section>
							)}

							<section className="group">
								<div className="group__head">
									<IconSwatch size={15} />
									<h3 className="eyebrow">Fabric</h3>
								</div>
								<p className="group__blurb">{FABRICS[opts.fabric].blurb}</p>
								<div className="swatches">
									{FABRIC_ORDER.map((id) => (
										<button
											key={id}
											type="button"
											className="swatch"
											aria-pressed={opts.fabric === id}
											title={FABRICS[id].blurb}
											onClick={() => {
												audio.wake();
												audio.tap();
												onOpts({ ...opts, fabric: id });
											}}
										>
											<i className={`fab-${id}`} />
											<span>{FABRICS[id].name}</span>
											<span className="swatch__tag">{FABRIC_TAGS[id]}</span>
										</button>
									))}
								</div>
							</section>

							<section className="group">
								<div className="group__head">
									<IconPalette size={15} />
									<h3 className="eyebrow">Dye</h3>
								</div>
								<div className="dyes">
									{DYES.map((d, i) => {
										const selected = opts.dye === d;
										return (
											<button
												key={d || "natural"}
												type="button"
												className="dye"
												aria-pressed={selected}
												aria-label={DYE_NAMES[i]}
												title={DYE_NAMES[i]}
												onClick={() => {
													audio.wake();
													audio.tap();
													onOpts({ ...opts, dye: d });
												}}
											>
												<span className="dye__dot" style={{ background: d || "var(--ink-700)" }}>
													{!d ? (
														<IconNatural size={15} />
													) : (
														selected && (
															<IconCheck size={14} color={isLightHex(d) ? "#18151d" : "#fff8f0"} />
														)
													)}
												</span>
											</button>
										);
									})}
								</div>
							</section>

							<section className="group">
								<div className="group__head">
									<IconSparkles size={15} />
									<h3 className="eyebrow">Pattern</h3>
								</div>
								<div className="pills">
									{PRINTS.map((p) => (
										<button
											key={p.id}
											type="button"
											className="pill"
											aria-pressed={activePrint === p.id}
											onClick={() => {
												audio.wake();
												audio.tap();
												onOpts({ ...opts, print: p.id });
											}}
										>
											{p.label}
										</button>
									))}
								</div>
							</section>
						</>
					)}

					{tab === "stage" && (
						<>
							<section className="group">
								<div className="group__head">
									<IconHanger size={15} />
									<h3 className="eyebrow">Hang it from</h3>
								</div>
								<div className="pills">
									{MOUNTS.map((m) => (
										<button
											key={m.id}
											type="button"
											className="pill"
											aria-pressed={opts.mount === m.id}
											onClick={() => {
												audio.wake();
												audio.tap();
												onOpts({ ...opts, mount: m.id });
											}}
										>
											{PIN_MOUNTS.has(m.id) ? <IconPin size={15} /> : <IconHanger size={15} />}
											{m.name}
										</button>
									))}
								</div>
							</section>

							<section className="group">
								<div className="group__head">
									<IconCompass size={15} />
									<h3 className="eyebrow">Environment</h3>
								</div>
								<div className="pills">
									{PLACES.map((p) => (
										<button
											key={p.id}
											type="button"
											className="pill"
											aria-pressed={opts.env === p.id}
											onClick={() => {
												audio.wake();
												audio.tap();
												onOpts({ ...opts, env: p.id });
											}}
										>
											<span
												className="pill__dot"
												style={{ background: ENV_DOTS[p.id] }}
												aria-hidden="true"
											/>
											{p.name}
										</button>
									))}
								</div>
							</section>
						</>
					)}

					{tab === "physics" && (
						<>
							<section className="group">
								<div className="group__head">
									<IconWind size={15} />
									<h3 className="eyebrow">Wind</h3>
								</div>
								<label className="slider">
									Strength
									<input
										type="range"
										min={0}
										max={100}
										step={1}
										value={Math.round(dials.wind)}
										onChange={(e) => onDials({ ...dials, wind: Number(e.target.value) })}
									/>
									<output>{Math.round(dials.wind)}%</output>
								</label>
								<div className="pills" role="group" aria-label="Wind direction">
									{WIND_DIRS.map((dir) => (
										<button
											key={dir.label}
											type="button"
											className="pill"
											aria-pressed={dials.windDir === dir.deg}
											onClick={() => {
												audio.wake();
												audio.tap();
												onDials({ ...dials, windDir: dir.deg });
											}}
										>
											{dir.label}
										</button>
									))}
								</div>
							</section>

							<section className="group">
								<div className="group__head">
									<IconGravity size={15} />
									<h3 className="eyebrow">Gravity</h3>
								</div>
								<div className="presets" role="group" aria-label="Gravity presets">
									{GRAVITY_PRESETS.map((gp) => (
										<button
											key={gp.label}
											type="button"
											className="pill"
											aria-pressed={Math.abs(dials.gravity - gp.value) < 0.03}
											onClick={() => {
												audio.wake();
												audio.tap();
												onDials({ ...dials, gravity: gp.value });
											}}
										>
											{gp.label}
										</button>
									))}
								</div>
								<label className="slider">
									Pull
									<input
										type="range"
										min={0}
										max={2}
										step={0.05}
										value={dials.gravity}
										onChange={(e) => onDials({ ...dials, gravity: Number(e.target.value) })}
									/>
									<output>{dials.gravity === 0 ? "0×" : `${dials.gravity.toFixed(2)}×`}</output>
								</label>
							</section>

							<section className="group">
								<div className="group__head">
									<IconGauge size={15} />
									<h3 className="eyebrow">Tear strength</h3>
								</div>
								<p className="group__blurb">{strengthTag(dials.strength)}</p>
								<label className="slider">
									Toughness
									<input
										type="range"
										min={0.4}
										max={2}
										step={0.05}
										value={dials.strength}
										aria-valuetext={`${dials.strength.toFixed(1)}× ${strengthTag(dials.strength)}`}
										onChange={(e) => onDials({ ...dials, strength: Number(e.target.value) })}
									/>
									<output>{dials.strength.toFixed(1)}×</output>
								</label>

								<div className="row" style={{ marginTop: 8 }}>
									<span className="row__icon" aria-hidden="true">
										<IconSlowMo size={18} active={dials.slowmo} />
									</span>
									<span className="row__label">Slow motion</span>
									<button
										type="button"
										className="switch"
										role="switch"
										aria-checked={dials.slowmo}
										aria-label="Slow motion"
										onClick={() => {
											const next = !dials.slowmo;
											audio.wake();
											audio.toggle(next);
											onDials({ ...dials, slowmo: next });
										}}
									/>
								</div>
							</section>

							<section className="group">
								<div className="group__head">
									<IconSparkles size={15} />
									<h3 className="eyebrow">Quick actions</h3>
								</div>
								<div className="quick-actions">
									<button
										type="button"
										className="btn btn--ghost"
										onClick={() => {
											audio.wake();
											audio.tap();
											onUnpinAll();
										}}
									>
										<IconUnpin size={16} />
										Unpin All
									</button>
									<button type="button" className="btn btn--ghost" onClick={randomize}>
										<IconShuffle size={16} />
										Randomize
									</button>
									<button
										type="button"
										className="btn btn--ghost"
										onClick={() => {
											audio.wake();
											onFresh();
										}}
									>
										<IconRestart size={16} />
										Fresh Cloth
									</button>
								</div>
							</section>
						</>
					)}
				</div>
			</div>
		</>
	);
}
