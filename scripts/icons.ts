const outline = [
	"arrow-down-tray",
	"arrow-left",
	"arrow-path",
	"arrow-right-start-on-rectangle",
	"arrow-top-right-on-square",
	"arrow-up-tray",
	"check",
	"check-circle",
	"chevron-down",
	"chevron-right",
	"clipboard-document",
	"clock",
	"cog-6-tooth",
	"device-phone-mobile",
	"exclamation-triangle",
	"eye",
	"eye-slash",
	"finger-print",
	"folder",
	"globe-alt",
	"information-circle",
	"key",
	"lock-closed",
	"lock-open",
	"magnifying-glass",
	"pencil-square",
	"plus",
	"qr-code",
	"server",
	"shield-check",
	"sparkles",
	"star",
	"trash",
	"user",
	"user-circle",
	"user-group",
	"sun",
	"moon",
	"computer-desktop",
	"ticket",
	"command-line",
	"credit-card",
	"document-text",
	"envelope",
	"identification",
	"question-mark-circle",
	"x-mark",
	"ellipsis-vertical",
	"calendar-days",
	"language",
	"arrow-uturn-left",
] as const;

const pathPattern = /<path\b[^>]*\bd="([^"]+)"[^>]*>/g;
const lines: string[] = [];

for (const name of outline) {
	const source = await Bun.file(`node_modules/heroicons/24/outline/${name}.svg`).text();
	const paths = [...source.matchAll(pathPattern)].map((match) => match[1]!);
	if (paths.length === 0) throw new Error(`No paths found in ${name}`);

	lines.push(`\t"${name}": ${JSON.stringify(paths)},`);
}

await Bun.write(
	"src/ui/icons.generated.ts",
	`export const iconPaths = {\n${lines.join("\n")}\n} as const;\n\nexport type IconName = keyof typeof iconPaths;\n`,
);
