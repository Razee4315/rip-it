import type { ToolId } from "@/engine/tools";
import type { ReactNode } from "react";

/** Small enamel illustrations for the tool tray and level brief. */
const tools: Record<ToolId, ReactNode> = {
	hand: (
		<g transform="rotate(-14 20 20)">
			<path
				fill="#ffc387"
				d="M11 20V9a3 3 0 0 1 6 0V6a3 3 0 0 1 6 0v2a3 3 0 0 1 6 0v5a3 3 0 0 1 6 0v10c0 9-5 14-13 14-6 0-9-3-12-8L4 19c-2-4 3-7 6-2Z"
			/>
			<path stroke="#b56242" strokeWidth="1.8" d="M17 10v7m6-8v7m6-3v5m-17 4q7-3 11 3" />
			<path stroke="#fff2c9" d="M14 10v5m6-8v5" />
		</g>
	),
	scissors: (
		<g transform="rotate(24 20 20)">
			<path fill="#b0d3e7" d="M15 27L30 2q4 5-1 13L19 29Z" />
			<path fill="#f0fcff" d="M24 28L9 2q-4 5 1 13l10 14Z" />
			<circle cx="20" cy="20" r="2.4" fill="#ffc556" />
			{[12, 28].map((x) => (
				<g key={x}>
					<circle cx={x} cy="30" r="7" fill="#ff594c" />
					<circle cx={x} cy="30" r="3" fill="#173854" stroke="none" />
				</g>
			))}
		</g>
	),
	blade: (
		<g transform="rotate(42 20 20)">
			<path fill="#e8f8ff" d="M15 22V9L25 1v21Z" />
			<path stroke="#76a2bf" strokeWidth="1.5" d="M16 15l8-6m-8 12 8-6" />
			<rect x="13" y="17" width="14" height="21" rx="4" fill="#ffad32" />
			<path stroke="#795024" strokeWidth="4" d="M20 22v10" />
			<path stroke="#ffeb90" d="M18 25h4" />
		</g>
	),
	torch: (
		<>
			<path
				fill="#ff5732"
				d="M22 38C6 38 2 26 9 14q0 6 4 6Q10 10 22 2q-1 8 8 14Q34 20 33 27q4-2 4-6 2 16-15 17Z"
			/>
			<path fill="#ffcb32" stroke="none" d="M20 36C11 35 10 29 13 24l3 3q4-4 4-13 18 18 0 22Z" />
			<path fill="#fffcd1" stroke="none" d="M21 36q-6-1 1-10 6 9-1 10Z" />
		</>
	),
	water: (
		<>
			<path fill="#39bafe" d="M20 2Q34 19 34 24a14 14 0 0 1-28 0Q6 19 20 2Z" />
			<path fill="#227bdf" stroke="none" d="M9 28q14 9 22-8c5 14-17 23-22 8Z" />
			<path stroke="#e2ffff" strokeWidth="3" d="M12 24q0-3 4-8" />
		</>
	),
	cracker: (
		<g transform="rotate(32 20 20)">
			<path stroke="#ffe0a1" d="M20 16Q13 6 26 6" />
			<rect fill="#f14b4c" x="12" y="12" width="16" height="25" rx="3" />
			<path stroke="#ffd54c" strokeWidth="3" d="M14 16h12m-12 17h12m-4-12-4 4h4l-4 4" />
			<path stroke="#fff3a2" d="M27 1v9m-5-5h10m-9-4 8 8" />
		</g>
	),
	pin: (
		<g transform="rotate(36 20 20)">
			<path fill="#ddf7ff" d="M17 19l3 20 3-20Z" />
			<path fill="#ff5658" d="M11 5Q20 2 29 5v4l-3 1v7q6 2 6 7H8q0-5 6-7v-7l-3-1Z" />
			<path stroke="#ffb4ae" d="M15 7h8m-6 5v4" />
		</g>
	),
	needle: (
		<>
			<path stroke="#f971a1" strokeWidth="3" d="M31 9C28 2 9 2 9 12c0 11 26-1 26 15q0 8-13 8" />
			<path fill="#ecfbff" d="M3 37L27 6C35-3 42 6 34 13Z" />
			<path stroke="#42688a" strokeWidth="3" d="M29 11l3-4" />
		</>
	),
	blower: (
		<>
			<circle cx="20" cy="20" r="17" fill="#16415a" stroke="#94deee" />
			{[0, 120, 240].map((a) => (
				<path
					key={a}
					transform={`rotate(${a} 20 20)`}
					fill="#6ee6ca"
					d="M18 21C1 11 24 1 28 10q1 6-7 11Z"
				/>
			))}
			<circle cx="20" cy="20" r="4" fill="#fff9ce" />
		</>
	),
};

export function ToolIcon({ tool, size = 32 }: { tool: ToolId; size?: number }) {
	return (
		<svg
			className="tool-art"
			viewBox="0 0 40 40"
			width={size}
			height={size}
			aria-hidden="true"
			fill="none"
			stroke="#09243c"
			strokeWidth="2"
			strokeLinecap="round"
			strokeLinejoin="round"
		>
			{tools[tool]}
		</svg>
	);
}
