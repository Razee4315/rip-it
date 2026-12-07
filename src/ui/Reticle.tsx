import type { ToolId } from "@/engine/tools";
import type { CSSProperties } from "react";

export type ReticleState = {
	visible: boolean;
	x: number;
	y: number;
	active: boolean;
	overCloth: boolean;
	tool: ToolId;
	strain: number;
	radiusPx: number;
	anchorX?: number;
	anchorY?: number;
	trail?: Array<{ x: number; y: number; age: number }>;
};

const AOE_TOOLS = new Set<ToolId>(["torch", "water", "needle", "blower"]);
const CUT_TOOLS = new Set<ToolId>(["scissors", "blade"]);
const TARGET_TOOLS = new Set<ToolId>(["cracker", "pin"]);

function clamp01(v: number): number {
	return v < 0 ? 0 : v > 1 ? 1 : v;
}

function strainColor(strain: number): string {
	if (strain > 0.72) return "#ff4824";
	if (strain > 0.38) return "#ffc44d";
	return "#f7f1e6";
}

/**
 * Zero-lag GPU-composited pointer reticle & tool feedback overlay.
 * Renders tension arc for Hand, cutting ribbons for Scissors/Blade, AOE halos for
 * Torch/Water/Needle/Blower, and precision snap crosshairs for Cracker/Pin.
 */
export function Reticle({ state }: { state: ReticleState | null }) {
	if (!state) return null;
	const hasTrail = CUT_TOOLS.has(state.tool) && Boolean(state.trail && state.trail.length >= 2);
	const hasAnchor =
		state.tool === "hand" && state.anchorX !== undefined && state.anchorY !== undefined;

	if (!state.visible && !hasTrail && !hasAnchor) return null;

	const strain = clamp01(state.strain);
	const isAoe = AOE_TOOLS.has(state.tool);
	const isCut = CUT_TOOLS.has(state.tool);
	const isTarget = TARGET_TOOLS.has(state.tool);

	// Hand radial tension ring geometry (48x48 viewBox)
	const handR = state.active ? 15 : 18;
	const handCirc = 2 * Math.PI * handR;
	const handDashOffset = handCirc * (1 - strain);

	// Clamped AOE ring diameter in CSS pixels
	const aoeRadius = Math.max(18, Math.min(220, Math.round(state.radiusPx || 32)));
	const aoeSize = aoeRadius * 2;

	const reticleStyle = {
		transform: `translate3d(${state.x}px, ${state.y}px, 0)`,
		"--reticle-r": `${aoeRadius}px`,
	} as CSSProperties;

	const anchorStyle = hasAnchor
		? ({
				transform: `translate3d(${state.anchorX}px, ${state.anchorY}px, 0)`,
			} as CSSProperties)
		: undefined;

	const trailPoints = hasTrail ? state.trail! : [];

	return (
		<div className="reticle-layer" aria-hidden="true">
			{/* Full-viewport SVG layer for cut trails and two-hand anchor tether */}
			{(hasTrail || (hasAnchor && state.visible)) && (
				<svg
					className="reticle-svg"
					width="100%"
					height="100%"
					aria-hidden="true"
					focusable="false"
				>
					{hasAnchor && state.visible && (
						<line
							className="reticle-tether"
							x1={state.anchorX}
							y1={state.anchorY}
							x2={state.x}
							y2={state.y}
							stroke={strainColor(strain)}
							strokeOpacity={0.28 + strain * 0.48}
						/>
					)}
					{hasTrail &&
						trailPoints.slice(1).map((pt, idx) => {
							const prev = trailPoints[idx];
							const life = clamp01(1 - (pt.age + prev.age) * 0.5);
							if (life <= 0.01) return null;
							const isBlade = state.tool === "blade";
							return (
								<g key={`${idx}-${Math.round(pt.x)}-${Math.round(pt.y)}`}>
									{isBlade && (
										<line
											x1={prev.x}
											y1={prev.y}
											x2={pt.x}
											y2={pt.y}
											stroke="#ff4824"
											strokeWidth={3.5 + life * 7}
											strokeOpacity={life * 0.34}
											strokeLinecap="round"
										/>
									)}
									<line
										x1={prev.x}
										y1={prev.y}
										x2={pt.x}
										y2={pt.y}
										stroke={isBlade ? "#fff5e0" : "#f7f1e6"}
										strokeWidth={isBlade ? 1.5 + life * 2.5 : 1.5 + life * 1.4}
										strokeOpacity={life * (isBlade ? 0.92 : 0.78)}
										strokeDasharray={isBlade ? undefined : "5 5"}
										strokeLinecap="round"
									/>
								</g>
							);
						})}
				</svg>
			)}

			{/* Desktop right-click / Shift anchor pin marker for two-hand tearing */}
			{hasAnchor && (
				<div className="reticle-anchor" style={anchorStyle}>
					<span className="reticle-anchor__ring" />
					<span className="reticle-anchor__dot" />
				</div>
			)}

			{/* Main GPU-composited pointer reticle */}
			{state.visible && (
				<div
					className={[
						"reticle",
						`reticle--${state.tool}`,
						state.active ? "reticle--active" : "reticle--idle",
						state.overCloth ? "reticle--cloth" : "",
						strain > 0.72 ? "reticle--hot" : "",
					]
						.filter(Boolean)
						.join(" ")}
					style={reticleStyle}
				>
					{state.tool === "hand" && (
						<svg
							className="reticle__hand-svg"
							width="48"
							height="48"
							viewBox="0 0 48 48"
							aria-hidden="true"
							focusable="false"
						>
							<circle className="reticle__hand-track" cx="24" cy="24" r={handR} />
							{strain > 0.01 && (
								<circle
									className="reticle__hand-arc"
									cx="24"
									cy="24"
									r={handR}
									stroke={strainColor(strain)}
									strokeDasharray={handCirc}
									strokeDashoffset={handDashOffset}
									transform="rotate(-90 24 24)"
								/>
							)}
							<circle
								className="reticle__dot"
								cx="24"
								cy="24"
								r={state.active ? 3.2 : 2.2}
								fill={strain > 0.38 ? strainColor(strain) : "#f7f1e6"}
							/>
						</svg>
					)}

					{isCut && (
						<svg
							className="reticle__cut-svg"
							width="36"
							height="36"
							viewBox="0 0 36 36"
							aria-hidden="true"
							focusable="false"
						>
							<line x1="18" y1="3" x2="18" y2="11" />
							<line x1="18" y1="25" x2="18" y2="33" />
							<line x1="3" y1="18" x2="11" y2="18" />
							<line x1="25" y1="18" x2="33" y2="18" />
							<circle className="reticle__glint" cx="18" cy="18" r={state.active ? 3.5 : 2.4} />
						</svg>
					)}

					{isAoe && (
						<div className="reticle__aoe" style={{ width: aoeSize, height: aoeSize }}>
							<span className="reticle__aoe-ring" />
							<span className="reticle__aoe-core" />
						</div>
					)}

					{isTarget && (
						<svg
							className="reticle__target-svg"
							width="36"
							height="36"
							viewBox="0 0 36 36"
							aria-hidden="true"
							focusable="false"
						>
							<circle
								className="reticle__target-ring"
								cx="18"
								cy="18"
								r={state.overCloth ? 11 : 14}
							/>
							<path
								className="reticle__target-ticks"
								d="M 18 2 V 7 M 18 29 V 34 M 2 18 H 7 M 29 18 H 34"
							/>
							<circle className="reticle__target-pip" cx="18" cy="18" r="2.6" />
						</svg>
					)}
				</div>
			)}
		</div>
	);
}
