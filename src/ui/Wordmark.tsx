/** "RIP IT!" stylized wordmark torn cleanly across the middle with a subtle vermilion seam. */
export function Wordmark({
	size = 30,
	className,
	animated = false,
}: {
	size?: number;
	className?: string;
	animated?: boolean;
}) {
	const text = (
		<>
			RIP <em>IT!</em>
		</>
	);
	return (
		<span
			className={`wordmark${animated ? " wordmark--animated" : ""}${className ? ` ${className}` : ""}`}
			style={{ fontSize: size }}
			role="img"
			aria-label="RIP IT!"
		>
			<span className="wordmark__half wordmark__half--top" aria-hidden="true">
				{text}
			</span>
			<span className="wordmark__seam" aria-hidden="true" />
			<span className="wordmark__half wordmark__half--bottom" aria-hidden="true">
				{text}
			</span>
		</span>
	);
}
