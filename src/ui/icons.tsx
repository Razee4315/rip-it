export { ToolIcon } from "./ToolIcon";
import type { Objective } from "@/game/types";
import { ArrowCounterClockwiseIcon } from "@phosphor-icons/react/ArrowCounterClockwise";
import { ArrowLineDownIcon } from "@phosphor-icons/react/ArrowLineDown";
import { ArrowRightIcon } from "@phosphor-icons/react/ArrowRight";
import { CaretLeftIcon } from "@phosphor-icons/react/CaretLeft";
import { CheckIcon } from "@phosphor-icons/react/Check";
import { ClockCountdownIcon } from "@phosphor-icons/react/ClockCountdown";
import { CoatHangerIcon } from "@phosphor-icons/react/CoatHanger";
import { CompassIcon } from "@phosphor-icons/react/Compass";
import { DropHalfBottomIcon } from "@phosphor-icons/react/DropHalfBottom";
import { EyeIcon } from "@phosphor-icons/react/Eye";
import { EyeSlashIcon } from "@phosphor-icons/react/EyeSlash";
import { FeatherIcon } from "@phosphor-icons/react/Feather";
import { FireIcon } from "@phosphor-icons/react/Fire";
import { FlameIcon } from "@phosphor-icons/react/Flame";
import { GaugeIcon } from "@phosphor-icons/react/Gauge";
import { GearSixIcon } from "@phosphor-icons/react/GearSix";
import { HandHeartIcon } from "@phosphor-icons/react/HandHeart";
import { HouseIcon } from "@phosphor-icons/react/House";
import { InfinityIcon } from "@phosphor-icons/react/Infinity";
import { InfoIcon } from "@phosphor-icons/react/Info";
import { KeyboardIcon } from "@phosphor-icons/react/Keyboard";
import { LockSimpleIcon } from "@phosphor-icons/react/LockSimple";
import { MonitorIcon } from "@phosphor-icons/react/Monitor";
import { MusicNotesIcon } from "@phosphor-icons/react/MusicNotes";
import { NeedleIcon } from "@phosphor-icons/react/Needle";
import { PaletteIcon } from "@phosphor-icons/react/Palette";
import { PauseIcon } from "@phosphor-icons/react/Pause";
import { PlanetIcon } from "@phosphor-icons/react/Planet";
import { PlayIcon } from "@phosphor-icons/react/Play";
import { PushPinIcon } from "@phosphor-icons/react/PushPin";
import { PushPinSlashIcon } from "@phosphor-icons/react/PushPinSlash";
import { SelectionIcon } from "@phosphor-icons/react/Selection";
import { ShieldCheckIcon } from "@phosphor-icons/react/ShieldCheck";
import { ShuffleIcon } from "@phosphor-icons/react/Shuffle";
import { SlidersHorizontalIcon } from "@phosphor-icons/react/SlidersHorizontal";
import { SparkleIcon } from "@phosphor-icons/react/Sparkle";
import { SpeakerHighIcon } from "@phosphor-icons/react/SpeakerHigh";
import { SpeakerSlashIcon } from "@phosphor-icons/react/SpeakerSlash";
import { SquaresFourIcon } from "@phosphor-icons/react/SquaresFour";
import { StarIcon } from "@phosphor-icons/react/Star";
import { SwatchesIcon } from "@phosphor-icons/react/Swatches";
import { TimerIcon } from "@phosphor-icons/react/Timer";
import { TrophyIcon } from "@phosphor-icons/react/Trophy";
import { VibrateIcon } from "@phosphor-icons/react/Vibrate";
import { WavesIcon } from "@phosphor-icons/react/Waves";
import { WindIcon } from "@phosphor-icons/react/Wind";
import { XIcon } from "@phosphor-icons/react/X";
import type { IconProps, IconWeight } from "@phosphor-icons/react/dist/lib/types";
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

export const IconTorch = ({ size = 24, active, weight, ...rest }: GameIconProps) => (
	<FlameIcon
		{...BASE_A11Y}
		size={size}
		weight={weight ?? (active ? "fill" : "duotone")}
		{...rest}
	/>
);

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
