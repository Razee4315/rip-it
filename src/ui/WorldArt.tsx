import type { EnvId } from "@/engine/gfx/environments";

const scenes = {
	backyard: (
		<>
			<circle cx="144" cy="34" r="23" fill="#ffe483" />
			<path fill="#fffbe0" d="M110 53q0-11 12-11 12-23 27-3 10-2 14 8h17v6Z" />
			<path fill="#477994" d="M0 117 58 46l34 38 27-21 61 43v14H0Z" />
			<path fill="#d4ede8" d="m38 70 20-24 24 27-23-12-7 10-1-7Z" />
			<path fill="#225662" d="M0 84q70 41 180-3v39H0Z" />
			<path d="M-8 15Q84 54 188 12" stroke="#50332e" strokeWidth="3" fill="none" />
			<path fill="#eb3f39" d="M52 31q33 8 67 0l6 54q-39 11-77 1Z" />
			<path
				d="M56 37q30 7 58 0l5 44q-33 9-65 1Z"
				fill="none"
				stroke="#ffecd5"
				strokeWidth="2"
				strokeDasharray="4 3"
			/>
			<path d="m59 22-2 18m54-18 3 18" stroke="#ffcb70" strokeWidth="6" />
			<path d="m88 44-14 21 10-2-6 16 19-24-10 3 12-14Z" fill="#ffdd69" />
		</>
	),
	theatre: (
		<>
			<path fill="#571538" d="M18 0h162v120H18Z" />
			<path fill="#ffdb7880" d="M52 0h9l91 120H78ZM148 0h-8L52 120h66Z" />
			<ellipse cx="98" cy="110" rx="53" ry="6" fill="#ffd270" />
			{[false, true].map((right) => (
				<g key={String(right)} transform={right ? "translate(196) scale(-1 1)" : undefined}>
					<path fill="#b91438" d="M0 0H94Q79 57 47 72L65 120H0Z" />
					<path
						fill="#ef4048"
						d="M58 0q2 41-20 68Q52 44 38 0ZM74 0q-3 40-32 70Q80 46 89 0ZM42 75l10 45H32Z"
					/>
					<path d="m15 65 36 6" stroke="#ffc74d" strokeWidth="6" />
				</g>
			))}
			<path fill="#ffe383" d="m99 32 7 14 15 2-11 11 2 16-13-8-15 8 4-16-13-11 16-2Z" />
		</>
	),
	forge: (
		<>
			<path
				fill="#ff812c"
				d="M59 100Q32 75 53 37q-1 12 12 20 21-15 15-54 27 19 30 45 16-7 17-24 30 45-7 76Z"
			/>
			<path fill="#ffe76c" d="M70 88q-11-21 3-29l4 9q15-14 14-33 18 19 9 34l20-13q7 24-9 32Z" />
			<path fill="#25364d" d="M33 63h40V53h78v21q-52 5-27 26l15 6v9H57v-9l17-6 7-15Q52 86 33 63Z" />
			<path fill="#7494a2" d="M41 69h52l-12 10H59Zm32-16h78v8H73Z" />
			<path stroke="#ffe16b" strokeWidth="4" d="m17 38 12 9m128-10 8-13M43 8l10 11" />
		</>
	),
	dojo: (
		<>
			<circle cx="103" cy="61" r="48" fill="#cd4b38" />
			<path fill="#fffae8" d="M5 20 81 50l28-37 8 46 40-27 18 4-16 3-54 57-59-27Z" />
			<path fill="#9abac7" d="m5 20 66 54 10-24Zm104-7L91 63l26-4ZM46 69l59 27-16-30Z" />
			<path fill="#eac280" d="m117 59 40-27-52 64-16-30Z" />
		</>
	),
};

export function WorldArt({ env }: { env: EnvId }) {
	if (env === "studio") return null;
	return (
		<svg
			aria-hidden="true"
			className="world__scene"
			viewBox="0 0 180 120"
			preserveAspectRatio="xMaxYMid slice"
		>
			{scenes[env]}
		</svg>
	);
}
