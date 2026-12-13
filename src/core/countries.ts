/** ISO 3166-1 codes of every country, the two letters followed by the three, and XK, which is in wide use for Kosovo. */
const CODES =
	"ADAND AEARE AFAFG AGATG AIAIA ALALB AMARM AOAGO AQATA ARARG ASASM ATAUT AUAUS AWABW AXALA AZAZE BABIH BBBRB BDBGD BEBEL BFBFA BGBGR BHBHR BIBDI BJBEN BLBLM BMBMU BNBRN BOBOL BQBES BRBRA BSBHS BTBTN BVBVT BWBWA BYBLR BZBLZ CACAN CCCCK CDCOD CFCAF CGCOG CHCHE CICIV CKCOK CLCHL CMCMR CNCHN COCOL CRCRI CUCUB CVCPV CWCUW CXCXR CYCYP CZCZE DEDEU DJDJI DKDNK DMDMA DODOM DZDZA ECECU EEEST EGEGY EHESH ERERI ESESP ETETH FIFIN FJFJI FKFLK FMFSM FOFRO FRFRA GAGAB GBGBR GDGRD GEGEO GFGUF GGGGY GHGHA GIGIB GLGRL GMGMB GNGIN GPGLP GQGNQ GRGRC GSSGS GTGTM GUGUM GWGNB GYGUY HKHKG HMHMD HNHND HRHRV HTHTI HUHUN IDIDN IEIRL ILISR IMIMN ININD IOIOT IQIRQ IRIRN ISISL ITITA JEJEY JMJAM JOJOR JPJPN KEKEN KGKGZ KHKHM KIKIR KMCOM KNKNA KPPRK KRKOR KWKWT KYCYM KZKAZ LALAO LBLBN LCLCA LILIE LKLKA LRLBR LSLSO LTLTU LULUX LVLVA LYLBY MAMAR MCMCO MDMDA MEMNE MFMAF MGMDG MHMHL MKMKD MLMLI MMMMR MNMNG MOMAC MPMNP MQMTQ MRMRT MSMSR MTMLT MUMUS MVMDV MWMWI MXMEX MYMYS MZMOZ NANAM NCNCL NENER NFNFK NGNGA NINIC NLNLD NONOR NPNPL NRNRU NUNIU NZNZL OMOMN PAPAN PEPER PFPYF PGPNG PHPHL PKPAK PLPOL PMSPM PNPCN PRPRI PSPSE PTPRT PWPLW PYPRY QAQAT REREU ROROU RSSRB RURUS RWRWA SASAU SBSLB SCSYC SDSDN SESWE SGSGP SHSHN SISVN SJSJM SKSVK SLSLE SMSMR SNSEN SOSOM SRSUR SSSSD STSTP SVSLV SXSXM SYSYR SZSWZ TCTCA TDTCD TFATF TGTGO THTHA TJTJK TKTKL TLTLS TMTKM TNTUN TOTON TRTUR TTTTO TVTUV TWTWN TZTZA UAUKR UGUGA UMUMI USUSA UYURY UZUZB VAVAT VCVCT VEVEN VGVGB VIVIR VNVNM VUVUT WFWLF WSWSM YEYEM YTMYT ZAZAF ZMZMB ZWZWE XKXKX";

const threeLetters = new Map(CODES.split(" ").map((pair) => [pair.slice(0, 2), pair.slice(2)]));
export const countryCodes: readonly string[] = [...threeLetters.keys()];

/** Other names in wide use, and those that the names from the browser leave out. */
const aliases: Record<string, string> = {
	usa: "US",
	unitedstatesofamerica: "US",
	america: "US",
	uk: "GB",
	greatbritain: "GB",
	england: "GB",
	scotland: "GB",
	wales: "GB",
	northernireland: "GB",
	czechrepublic: "CZ",
	holland: "NL",
	thenetherlands: "NL",
	turkey: "TR",
	macedonia: "MK",
	republicofireland: "IE",
	burma: "MM",
	swaziland: "SZ",
	capeverde: "CV",
	ivorycoast: "CI",
	russianfederation: "RU",
	southkorea: "KR",
	republicofkorea: "KR",
	vietnam: "VN",
};

const plain = (text: string) =>
	text
		.normalize("NFD")
		.replace(/[^\p{L}\p{N}]/gu, "")
		.toLowerCase();

/** The name of a country in a language, or the text itself when it is not a country code. */
export function countryName(country: string, language: string): string {
	if (!threeLetters.has(country)) return country;
	try {
		return new Intl.DisplayNames([language], { type: "region" }).of(country) ?? country;
	} catch {
		return country;
	}
}

/** Languages whose country names are understood when they are imported. */
const spoken = ["en", "de", "fr", "sl", "es", "it", "hr", "pt", "nl", "pl"];
let known: Map<string, string> | null = null;

/** The code of a country written as a code or a name, or the text itself when it is not known. */
export function countryCode(country: string): string {
	const text = country.trim();
	if (/^[a-z]{2}$/i.test(text) && threeLetters.has(text.toUpperCase())) return text.toUpperCase();
	if (!known) {
		known = new Map(Object.entries(aliases));
		for (const [code, long] of threeLetters) known.set(long.toLowerCase(), code);
		for (const language of spoken)
			for (const code of countryCodes) if (!known.has(plain(countryName(code, language)))) known.set(plain(countryName(code, language)), code);
	}
	return known.get(plain(text)) ?? text;
}

export const countryThreeLetters = (country: string): string => threeLetters.get(country) ?? "";

/** The names a country menu of a website may use next to its name in the language of the page. */
export const countryAliases = (country: string): string[] => Object.keys(aliases).filter((name) => aliases[name] === country);
