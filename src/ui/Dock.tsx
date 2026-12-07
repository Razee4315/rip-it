import { audio } from "@/engine/audio/audio";
import { TOOLS, type ToolId } from "@/engine/tools";
import { haptic } from "@/lib/haptics";
import { useEffect, useRef, useState } from "react";
import { ToolIcon } from "./icons";

export type Toast = { id: number; title?: string; text: string };

type Props = {
	tools: ToolId[];
	tool: ToolId;
	left: Partial<Record<ToolId, number>>;
	limits?: Partial<Record<ToolId, number>>;
	toast: Toast | null;
	haptics?: boolean;
	shifted?: boolean;
	onTool: (t: ToolId) => void;
};

function allowance(tool: ToolId, left: number): string {
	const v = Math.max(0, left);
	return TOOLS[tool].unit === "seconds" ? `${v.toFixed(v < 10 ? 1 : 0)}s` : String(Math.ceil(v));
}

function isFinePointer(): boolean {
	return (
		typeof window !== "undefined" &&
		Boolean(window.matchMedia?.("(hover: hover) and (pointer: fine)").matches)
	);
}

function toolHint(t: ToolId, desktop: boolean): string {
	if (t === "hand" && desktop) {
		return "Grab and pull — Right-click or Shift-drag to anchor a second hand.";
	}
	return TOOLS[t].hint;
}

/** The tools for this level, along the bottom edge under the player's thumb. */
export function Dock({
	tools,
	tool,
	left,
	limits,
	toast,
	haptics = false,
	shifted = false,
	onTool,
}: Props) {
	const [hintShown, setHintShown] = useState(true);
	const [hovered, setHovered] = useState<ToolId | null>(null);
	const btnRefs = useRef<Partial<Record<ToolId, HTMLButtonElement | null>>>({});
	const isRail = tools.length > 5;
	const desktop = isFinePointer();

	// Briefly reveal tool guidance whenever the active tool changes, then fade cleanly.
	useEffect(() => {
		setHintShown(true);
		const timer = setTimeout(() => setHintShown(false), 3500);
		return () => clearTimeout(timer);
	}, [tool, tools]);

	// Keep the selected tool centered when scrolling the mobile sandbox snap-rail.
	useEffect(() => {
		if (!isRail) return;
		const el = btnRefs.current[tool];
		el?.scrollIntoView({ behavior: "smooth", block: "nearest", inline: "center" });
	}, [tool, isRail]);

	const activeHintTool = hovered ?? tool;
	const showHintPill = (hintShown || hovered !== null) && !toast;

	return (
		<div className={`dock${isRail ? " dock--rail" : ""}${shifted ? " dock--shifted" : ""}`}>
			{toast && (
				<div className="toast" key={toast.id} role="status" aria-live="polite" aria-atomic="true">
					{toast.title && <b>{toast.title}</b>}
					{toast.text}
				</div>
			)}

			<p
				className={`dock__hint${showHintPill ? " dock__hint--show" : ""}`}
				aria-live="polite"
				aria-hidden={!showHintPill}
			>
				<b>{TOOLS[activeHintTool].name}</b>
				<span>{toolHint(activeHintTool, desktop)}</span>
			</p>

			<nav
				className={`dock__row${isRail ? " dock__row--rail" : ""}`}
				aria-label="Tools"
				role="toolbar"
			>
				{tools.map((t) => {
					const selected = t === tool;
					const rem = left[t];
					const cap = limits?.[t];
					const empty = rem !== undefined && rem <= 0;
					const ratio =
						rem !== undefined && cap !== undefined && cap > 0
							? Math.max(0, Math.min(1, rem / cap))
							: null;
					const low = ratio !== null ? ratio <= 0.25 : rem !== undefined && rem <= 1;
					const mid = ratio !== null && ratio > 0.25 && ratio <= 0.5;
					const ariaLabel =
						rem !== undefined
							? empty
								? `${TOOLS[t].name}, empty`
								: `${TOOLS[t].name}, ${allowance(t, rem)} left`
							: TOOLS[t].name;

					return (
						<button
							key={t}
							ref={(el) => {
								btnRefs.current[t] = el;
							}}
							type="button"
							className={`tool${selected ? " tool--on" : ""}${empty ? " tool--empty" : ""}`}
							aria-label={ariaLabel}
							aria-keyshortcuts={TOOLS[t].key}
							aria-pressed={selected}
							disabled={empty}
							onPointerEnter={(e) => {
								if (e.pointerType === "mouse") setHovered(t);
							}}
							onPointerLeave={() => {
								setHovered((cur) => (cur === t ? null : cur));
							}}
							onClick={() => {
								if (!selected) {
									audio.wake();
									audio.tap();
									if (haptics) haptic(6, "low");
								}
								onTool(t);
							}}
						>
							<ToolIcon tool={t} active={selected} size={22} />
							<span className="tool__name" aria-hidden="true">
								{TOOLS[t].name}
							</span>
							{ratio !== null && (
								<span className="tool__fuel" aria-hidden="true">
									<span
										className={`tool__fuel-fill${low ? " tool__fuel-fill--low" : mid ? " tool__fuel-fill--mid" : ""}`}
										style={{ transform: `scaleX(${ratio})` }}
									/>
								</span>
							)}
							{rem !== undefined && (
								<span className={`tool__left${low ? " tool__left--low" : ""}`}>
									{allowance(t, rem)}
								</span>
							)}
							{tools.length > 1 && <kbd className="tool__key">{TOOLS[t].key}</kbd>}
						</button>
					);
				})}
			</nav>
		</div>
	);
}
