/**
 * RIP IT! v2.0 icon facade — powered by @phosphor-icons/react v2 (duotone/bold/fill)
 * with 2 bespoke 256×256 Phosphor-parity duotone SVGs for domain-specific mechanics
 * (firecracker & torn-cloth split).
 */
import type { ToolId } from "@/engine/tools";
import type { Objective } from "@/game/types";
import {
	ArrowCounterClockwiseIcon,
	ArrowLineDownIcon,
	ArrowRightIcon,
	CaretLeftIcon,
	CheckIcon,
	ClockCountdownIcon,
	CoatHangerIcon,
	CompassIcon,
	DropHalfBottomIcon,
	DropIcon,
	EyeIcon,
	EyeSlashIcon,
	FanIcon,
	FeatherIcon,
	FireIcon,
	FlameIcon,
	GaugeIcon,
	GearSixIcon,
	HandGrabbingIcon,
	HandHeartIcon,
	HouseIcon,
	type IconProps,
	type IconWeight,
	InfinityIcon,
	InfoIcon,
	KeyboardIcon,
	KnifeIcon,
	LockSimpleIcon,
	MonitorIcon,
	MusicNotesIcon,
	NeedleIcon,
	PaletteIcon,
	PauseIcon,
	PlanetIcon,
	PlayIcon,
	PushPinIcon,
	PushPinSlashIcon,
	ScissorsIcon,
	SelectionIcon,
	ShieldCheckIcon,
	ShuffleIcon,
	SlidersHorizontalIcon,
	SparkleIcon,
	SpeakerHighIcon,
	SpeakerSlashIcon,
	SquaresFourIcon,
	StarIcon,
	SwatchesIcon,
	TimerIcon,
	TrophyIcon,
	VibrateIcon,
	WavesIcon,
	WindIcon,
	XIcon,
} from "@phosphor-icons/react";
import type { CSSProperties, ReactNode, SVGProps } from "react";

export type GameIconProps = Omit<IconProps, "ref"> & {
	/** Highlights active / selected tool or control states with stronger optical weight. */
	active?: boolean;
};

type BespokeProps = {
	size?: number | string;
	weight?: IconWeight;
	active?: boolean;
	color?: string;
} & Omit<SVGProps<SVGSVGElement>, "ref">;

const BASE_A11Y = {
	"aria-hidden": true as const,
	focusable: "false" as const,
};

/** 256×256 Phosphor-parity SVG canvas (16px stroke weight, round caps/joins, 0.2 duotone fill). */
function PhosphorCanvas({
	size = 24,
	color = "currentColor",
	children,
	...rest
}: BespokeProps & { children: ReactNode }) {
	return (
		<svg
			xmlns="http://www.w3.org/2000/svg"
			width={size}
			height={size}
			viewBox="0 0 256 256"
			fill="none"
			stroke={color}
			strokeWidth={16}
			strokeLinecap="round"
			strokeLinejoin="round"
			aria-hidden="true"
			focusable="false"
			{...rest}
		>
			{children}
		</svg>
	);
}

// ── tools ───────────────────────────────────────────────────────

export const IconHand = ({ size = 24, active, weight, ...rest }: GameIconProps) => (
	<HandGrabbingIcon
		{...BASE_A11Y}
		size={size}
		weight={weight ?? (active ? "fill" : "duotone")}
		{...rest}
	/>
);

export const IconScissors = ({ size = 24, active, weight, ...rest }: GameIconProps) => (
	<ScissorsIcon
		{...BASE_A11Y}
		size={size}
		weight={weight ?? (active ? "bold" : "duotone")}
		{...rest}
	/>
);

export const IconBlade = ({ size = 24, active, weight, ...rest }: GameIconProps) => (
	<KnifeIcon
		{...BASE_A11Y}
		size={size}
		weight={weight ?? (active ? "fill" : "duotone")}
		{...rest}
	/>
);

export const IconTorch = ({ size = 24, active, weight, ...rest }: GameIconProps) => (
	<FlameIcon
		{...BASE_A11Y}
		size={size}
		weight={weight ?? (active ? "fill" : "duotone")}
		{...rest}
	/>
);

export const IconWater = ({ size = 24, active, weight, ...rest }: GameIconProps) => (
	<DropIcon {...BASE_A11Y} size={size} weight={weight ?? (active ? "fill" : "duotone")} {...rest} />
);

/** Bespoke Phosphor-parity firecracker on 256×256 grid (16px stroke + 0.2 duotone layer). */
export const IconCracker = ({
	size = 24,
	active,
	weight,
	color = "currentColor",
	...rest
}: BespokeProps) => {
	const w = weight ?? (active ? "fill" : "duotone");
	const filled = w === "fill";
	const duotone = w === "duotone";
	const sw = w === "bold" ? 20 : 16;
	return (
		<PhosphorCanvas size={size} color={color} strokeWidth={sw} {...rest}>
			<g transform="rotate(-32 104 156)">
				{(duotone || filled) && (
					<rect
						x="68"
						y="94"
						width="72"
						height="124"
						rx="16"
						fill={color}
						fillOpacity={filled ? 0.92 : 0.2}
						stroke="none"
					/>
				)}
				<rect x="68" y="94" width="72" height="124" rx="16" />
				{!filled && (
					<>
						<line x1="68" y1="138" x2="140" y2="124" />
						<line x1="68" y1="178" x2="140" y2="164" />
					</>
				)}
			</g>
			{/* curved fuse */}
			<path d="M 134 94 C 142 66, 164 56, 184 62" />
			{/* crisp 4-point spark star */}
			<path
				d="M 204 32 L 204 52 M 204 84 L 204 100 M 174 68 L 188 68 M 220 68 L 236 68"
				strokeWidth={sw}
			/>
			<circle cx="204" cy="68" r="8" fill={color} stroke="none" />
		</PhosphorCanvas>
	);
};

export const IconPin = ({ size = 24, active, weight, ...rest }: GameIconProps) => (
	<PushPinIcon
		{...BASE_A11Y}
		size={size}
		weight={weight ?? (active ? "fill" : "duotone")}
		{...rest}
	/>
);

export const IconNeedle = ({ size = 24, active, weight, ...rest }: GameIconProps) => (
	<NeedleIcon
		{...BASE_A11Y}
		size={size}
		weight={weight ?? (active ? "bold" : "duotone")}
		{...rest}
	/>
);

export const IconBlower = ({ size = 24, active, weight, ...rest }: GameIconProps) => (
	<FanIcon {...BASE_A11Y} size={size} weight={weight ?? (active ? "fill" : "duotone")} {...rest} />
);

const TOOL_ICONS: Record<ToolId, (p: GameIconProps) => JSX.Element> = {
	hand: IconHand,
	scissors: IconScissors,
	blade: IconBlade,
	torch: IconTorch,
	water: IconWater,
	cracker: IconCracker,
	pin: IconPin,
	needle: IconNeedle,
	blower: IconBlower,
};

export function ToolIcon({
	tool,
	size = 24,
	active = false,
	className,
	style,
}: {
	tool: ToolId;
	size?: number;
	active?: boolean;
	className?: string;
	style?: CSSProperties;
}) {
	const C = TOOL_ICONS[tool];
	return <C size={size} active={active} className={className} style={style} />;
}

// ── interface & chrome ──────────────────────────────────────────

export const IconPlay = ({ size = 24, weight = "fill", ...rest }: GameIconProps) => (
	<PlayIcon {...BASE_A11Y} size={size} weight={weight} {...rest} />
);

export const IconPause = ({ size = 24, weight = "fill", ...rest }: GameIconProps) => (
	<PauseIcon {...BASE_A11Y} size={size} weight={weight} {...rest} />
);

export const IconRestart = ({ size = 24, weight = "bold", ...rest }: GameIconProps) => (
	<ArrowCounterClockwiseIcon {...BASE_A11Y} size={size} weight={weight} {...rest} />
);

export const IconRefresh = ({ size = 24, weight = "bold", ...rest }: GameIconProps) => (
	<ArrowCounterClockwiseIcon {...BASE_A11Y} size={size} weight={weight} {...rest} />
);

export const IconGrid = ({ size = 24, active, weight, ...rest }: GameIconProps) => (
	<SquaresFourIcon
		{...BASE_A11Y}
		size={size}
		weight={weight ?? (active ? "fill" : "duotone")}
		{...rest}
	/>
);

export const IconSliders = ({ size = 24, active, weight, ...rest }: GameIconProps) => (
	<SlidersHorizontalIcon
		{...BASE_A11Y}
		size={size}
		weight={weight ?? (active ? "bold" : "duotone")}
		{...rest}
	/>
);

export const IconSettings = ({ size = 24, active, weight, ...rest }: GameIconProps) => (
	<GearSixIcon
		{...BASE_A11Y}
		size={size}
		weight={weight ?? (active ? "fill" : "duotone")}
		{...rest}
	/>
);

export const IconSound = ({ size = 24, weight = "duotone", ...rest }: GameIconProps) => (
	<SpeakerHighIcon {...BASE_A11Y} size={size} weight={weight} {...rest} />
);

export const IconSoundOff = ({ size = 24, weight = "duotone", ...rest }: GameIconProps) => (
	<SpeakerSlashIcon {...BASE_A11Y} size={size} weight={weight} {...rest} />
);

export const IconVibrate = ({ size = 24, weight = "duotone", ...rest }: GameIconProps) => (
	<VibrateIcon {...BASE_A11Y} size={size} weight={weight} {...rest} />
);

export const IconStar = ({
	size = 24,
	filled = true,
	weight,
	...rest
}: GameIconProps & { filled?: boolean }) => (
	<StarIcon {...BASE_A11Y} size={size} weight={weight ?? (filled ? "fill" : "duotone")} {...rest} />
);

export const IconLock = ({ size = 24, weight = "duotone", ...rest }: GameIconProps) => (
	<LockSimpleIcon {...BASE_A11Y} size={size} weight={weight} {...rest} />
);

export const IconBack = ({ size = 24, weight = "bold", ...rest }: GameIconProps) => (
	<CaretLeftIcon {...BASE_A11Y} size={size} weight={weight} {...rest} />
);

export const IconNext = ({ size = 24, weight = "bold", ...rest }: GameIconProps) => (
	<ArrowRightIcon {...BASE_A11Y} size={size} weight={weight} {...rest} />
);

export const IconCheck = ({ size = 24, weight = "bold", ...rest }: GameIconProps) => (
	<CheckIcon {...BASE_A11Y} size={size} weight={weight} {...rest} />
);

export const IconCross = ({ size = 24, weight = "bold", ...rest }: GameIconProps) => (
	<XIcon {...BASE_A11Y} size={size} weight={weight} {...rest} />
);

export const IconClock = ({ size = 24, weight = "duotone", ...rest }: GameIconProps) => (
	<ClockCountdownIcon {...BASE_A11Y} size={size} weight={weight} {...rest} />
);

export const IconTimer = ({ size = 24, weight = "duotone", ...rest }: GameIconProps) => (
	<TimerIcon {...BASE_A11Y} size={size} weight={weight} {...rest} />
);

export const IconShield = ({ size = 24, weight = "duotone", ...rest }: GameIconProps) => (
	<ShieldCheckIcon {...BASE_A11Y} size={size} weight={weight} {...rest} />
);

export const IconEye = ({ size = 24, weight = "duotone", ...rest }: GameIconProps) => (
	<EyeIcon {...BASE_A11Y} size={size} weight={weight} {...rest} />
);

export const IconEyeSlash = ({ size = 24, weight = "duotone", ...rest }: GameIconProps) => (
	<EyeSlashIcon {...BASE_A11Y} size={size} weight={weight} {...rest} />
);

/** Bespoke Phosphor-parity torn-fabric split on 256×256 grid (16px stroke + 0.2 duotone layer). */
export const IconSplit = ({
	size = 24,
	active,
	weight,
	color = "currentColor",
	...rest
}: BespokeProps) => {
	const w = weight ?? (active ? "fill" : "duotone");
	const filled = w === "fill";
	const duotone = w === "duotone";
	const sw = w === "bold" ? 20 : 16;
	const leftPath =
		"M 44 44 H 110 L 94 86 L 114 128 L 92 170 L 108 212 H 44 A 12 12 0 0 1 32 200 V 56 A 12 12 0 0 1 44 44 Z";
	const rightPath =
		"M 150 44 H 212 A 12 12 0 0 1 224 56 V 200 A 12 12 0 0 1 212 212 H 148 L 132 170 L 154 128 L 134 86 L 150 44 Z";
	return (
		<PhosphorCanvas size={size} color={color} strokeWidth={sw} {...rest}>
			{(duotone || filled) && (
				<>
					<path d={leftPath} fill={color} fillOpacity={filled ? 0.9 : 0.2} stroke="none" />
					<path d={rightPath} fill={color} fillOpacity={filled ? 0.9 : 0.2} stroke="none" />
				</>
			)}
			<path d={leftPath} />
			<path d={rightPath} />
		</PhosphorCanvas>
	);
};

export const IconTearSplit = IconSplit;

export const IconDrop = ({ size = 24, weight = "bold", ...rest }: GameIconProps) => (
	<ArrowLineDownIcon {...BASE_A11Y} size={size} weight={weight} {...rest} />
);

export const IconDashed = ({ size = 24, weight = "duotone", ...rest }: GameIconProps) => (
	<SelectionIcon {...BASE_A11Y} size={size} weight={weight} {...rest} />
);

export const IconInfinity = ({ size = 24, weight = "bold", ...rest }: GameIconProps) => (
	<InfinityIcon {...BASE_A11Y} size={size} weight={weight} {...rest} />
);

// ── Wave 2 semantic UI, Settings & Sandbox icons ────────────────

export const IconMusic = ({ size = 24, weight = "duotone", ...rest }: GameIconProps) => (
	<MusicNotesIcon {...BASE_A11Y} size={size} weight={weight} {...rest} />
);

export const IconAmbience = ({ size = 24, weight = "duotone", ...rest }: GameIconProps) => (
	<WavesIcon {...BASE_A11Y} size={size} weight={weight} {...rest} />
);

export const IconSparkles = ({ size = 24, weight = "duotone", ...rest }: GameIconProps) => (
	<SparkleIcon {...BASE_A11Y} size={size} weight={weight} {...rest} />
);

export const IconWind = ({ size = 24, weight = "duotone", ...rest }: GameIconProps) => (
	<WindIcon {...BASE_A11Y} size={size} weight={weight} {...rest} />
);

export const IconGravity = ({ size = 24, weight = "duotone", ...rest }: GameIconProps) => (
	<PlanetIcon {...BASE_A11Y} size={size} weight={weight} {...rest} />
);

export const IconSlowMo = ({ size = 24, active, weight, ...rest }: GameIconProps) => (
	<ClockCountdownIcon
		{...BASE_A11Y}
		size={size}
		weight={weight ?? (active ? "fill" : "duotone")}
		{...rest}
	/>
);

export const IconPalette = ({ size = 24, weight = "duotone", ...rest }: GameIconProps) => (
	<PaletteIcon {...BASE_A11Y} size={size} weight={weight} {...rest} />
);

export const IconSwatch = ({ size = 24, weight = "duotone", ...rest }: GameIconProps) => (
	<SwatchesIcon {...BASE_A11Y} size={size} weight={weight} {...rest} />
);

export const IconTrophy = ({ size = 24, weight = "duotone", ...rest }: GameIconProps) => (
	<TrophyIcon {...BASE_A11Y} size={size} weight={weight} {...rest} />
);

export const IconKeyboard = ({ size = 24, weight = "duotone", ...rest }: GameIconProps) => (
	<KeyboardIcon {...BASE_A11Y} size={size} weight={weight} {...rest} />
);

export const IconUnpin = ({ size = 24, weight = "duotone", ...rest }: GameIconProps) => (
	<PushPinSlashIcon {...BASE_A11Y} size={size} weight={weight} {...rest} />
);

export const IconShuffle = ({ size = 24, weight = "bold", ...rest }: GameIconProps) => (
	<ShuffleIcon {...BASE_A11Y} size={size} weight={weight} {...rest} />
);

export const IconInfo = ({ size = 24, weight = "duotone", ...rest }: GameIconProps) => (
	<InfoIcon {...BASE_A11Y} size={size} weight={weight} {...rest} />
);

export const IconGauge = ({ size = 24, active, weight, ...rest }: GameIconProps) => (
	<GaugeIcon
		{...BASE_A11Y}
		size={size}
		weight={weight ?? (active ? "fill" : "duotone")}
		{...rest}
	/>
);

export const IconMonitor = ({ size = 24, weight = "duotone", ...rest }: GameIconProps) => (
	<MonitorIcon {...BASE_A11Y} size={size} weight={weight} {...rest} />
);

export const IconHandHeart = ({ size = 24, weight = "duotone", ...rest }: GameIconProps) => (
	<HandHeartIcon {...BASE_A11Y} size={size} weight={weight} {...rest} />
);

export const IconFlame = ({ size = 24, active, weight, ...rest }: GameIconProps) => (
	<FireIcon {...BASE_A11Y} size={size} weight={weight ?? (active ? "fill" : "duotone")} {...rest} />
);

export const IconHome = ({ size = 24, weight = "duotone", ...rest }: GameIconProps) => (
	<HouseIcon {...BASE_A11Y} size={size} weight={weight} {...rest} />
);

export const IconFeather = ({ size = 24, weight = "duotone", ...rest }: GameIconProps) => (
	<FeatherIcon {...BASE_A11Y} size={size} weight={weight} {...rest} />
);

export const IconNatural = ({ size = 24, weight = "duotone", ...rest }: GameIconProps) => (
	<DropHalfBottomIcon {...BASE_A11Y} size={size} weight={weight} {...rest} />
);

export const IconHanger = ({ size = 24, weight = "duotone", ...rest }: GameIconProps) => (
	<CoatHangerIcon {...BASE_A11Y} size={size} weight={weight} {...rest} />
);

export const IconCompass = ({ size = 24, weight = "duotone", ...rest }: GameIconProps) => (
	<CompassIcon {...BASE_A11Y} size={size} weight={weight} {...rest} />
);

// ── objectives ──────────────────────────────────────────────────

export function ObjectiveIcon({
	type,
	size = 20,
	active = false,
	className,
	style,
}: {
	type: Objective["type"];
	size?: number;
	active?: boolean;
	className?: string;
	style?: CSSProperties;
}) {
	const p = { size, active, className, style };
	switch (type) {
		case "pieces":
			return <IconSplit {...p} />;
		case "clear":
			return <IconDrop {...p} />;
		case "burn":
			return <IconTorch {...p} weight={active ? "fill" : "duotone"} />;
		case "cutout":
			return <IconDashed {...p} />;
		case "protect":
			return <IconShield {...p} />;
		case "reveal":
			return <IconEye {...p} />;
		case "mend":
			return <IconNeedle {...p} />;
		default:
			return <IconInfinity {...p} />;
	}
}
