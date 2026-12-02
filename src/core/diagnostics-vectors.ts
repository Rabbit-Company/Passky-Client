// Known answers for the diagnostics checks. Hashes, TOTP, AES, Ed25519 and XChaCha20-Poly1305 come from the RFCs or
// from independent implementations (Python hashlib and cryptography, Bun's Argon2). Account keys, vault items and
// X-Wing were produced by the libraries the client ships, so a device that disagrees can not read data made elsewhere.

export const abc = {
	sha1: "a9993e364706816aba3e25717850c26c9cd0d89d",
	sha256: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
	sha512: "ddaf35a193617abacc417349ae20413112e6fa4e89a97ea20a9eeee64b55d39a2192992a274fc1a836ba3c23a3feebbd454d4423643ce80e2a9ac94fa54ca49f",
	blake2b: "ba80a53f981c4d0d6a2797b69f12f6e94c212f14685ac4b74b12bb6fdbffa2d17d87c5392aab792dc252d5de4533cc9518d38aa8dbf1925ab92386edd4009923",
};

export const keyedBlake2b = { message: "Passky", secret: "secret", hash: "ec99ee0fc677f2efe7ed1152264d14c6539c1646a6857538d3e2df39fc609ebb" };

export const argon2id = {
	password: "password",
	salt: "somesaltsomesalt",
	// The default account cost: 64 MiB, 3 iterations, 4 lanes.
	standard: "81db97a7e67a891784a2599bc879f957cb3512d273984bd97d8a18fc59ff01e2",
	// 4 MiB, 3 iterations, 1 lane, for the worker check.
	small: "06fb80ed27de6ec202ddfe204b2eff122d6cebe86c11f68eb8264c6e5ff2fd28",
};

export const account = {
	username: "diagnostics",
	password: "correct horse battery staple",
	kdf: "$argon2id$v=19$m=19456,t=2,p=1$cGFzc2t5ZGlhZ25vc3RpYw",
	authenticationHash: "1f0ada5068998cbda56ae86b928cf2404c357aa12ada44e5533237188ce53aff436ee20ae47126cd94b6d57f238ad80784bab756bc86c56cad4b39f8ed213fc3",
	vaultKey: "b59de6da2a4ba2c37a680949ee09cd974194ec3706bcd05f5d95d04c0f013a93",
	legacyAuthenticationHash: "9c1d0ab3166c8b96efe0e2fc35d1ac873757ec64d849d4531e7ff8d8729a5fcbd9798c70c1dd48803458070d232b57938727e7db2a038df6efd254e6c31d4e78",
	legacyVaultKey: "7bc87eb80831b355ab0dccc8a210180d4e0b01a603af0a23c645fbc09fca4a0491e6aeec57a87cdd6ead192247daa257981beec0e09edb1a10f1bb159dba001a",
};

export const entry = {
	website: "passky.org",
	username: "diagnostics",
	password: "Ünïcødé ✓ 123",
	message: "note",
	folder: "Work",
	favorite: false,
	otp: "",
	kind: "login",
	data: "",
} as const;

export const encryptedEntry = {
	website: "Y8u2i7VeqhwuWzWwubq7r0cg+64iA6ZUHnIrzBpjogTop/CvfyCa1yxBjBTIcTXbGEoAyT0yXICTJm3bOMlMkRtF+OusxT01",
	username: "LMHICgMpiILWPeSfR7vKU0GVyjo4ZVa7TQIPYY57q13vvJbuK72OVonw6U5zFR0Oqy8OJCUNt35M0GJSDeTEK9KjMA9uM3EB",
	password: "znSXITrlbVU8azGNn32ZQkBvd8mCr+Qezqzmg2/MKNqUgC7IXKdiSscldYPxDdDr7CAWJhs4i5uzadPX9BIi8FZ9HV416ZRM",
	message:
		"0KL4Z50YMCdMS1P/tbj5RPdU3h7tl30EkeX/p1g/vPYWuAYkU/qoCGpQwbVYvOTtxKaPRqP2VZVDivQMK4tXrMLGXdzUCUOXDHZXN10zZDEdQJcBXnFhFk1+7ML3y1GP9LZvggy/NMOT/hUJJTgx58Ho1L+YP3Judtl0LJOGEOL8Lcor/r5YhKQVNh6WAHC0USk4/b1yRG/yv26OF37VAbAEOae6UjQJudZptJyYjSwoijzkayxMftQ/FXgl4BN9GFc9bUrIoCtJb4SREe7kS2ELBs5jEgAiI47kMSq979YuB6zlKHB5FAklXQgyKBWP973VN98upvaMK3rY56xpJ50tP0L1f3HsU5cO2ZMz0jYHpMdT3JneFcBPJ6Iyyt7KA/VUdopzJFo=",
	folder: "+S/3YNx0Vl7YaVeEHYpHRcQt4xWmhrV6ovPDY1pMQTaU6SkN90kK/xmFRG7q0ZrNK/aGZZHooRSx13VmyR6klu1uva072XFU",
	favorite: "YOKVMGm/gU5yNH773Gk0cdo3syvsSrJ7foy1E+FvWrOUa7+FuzkZ1tb+rkUTu6BhW6xNEjYeGO9gQepkihH+t3lmpM7YOfnK",
	otp: "f+lx80hOSUApPyXC7kf/CL2DaKG1vPy5AR9ET+d3sS+hZDMyPb4Y01PoOsDxU+qcGKOV4gbV2j5DD3kByJHHwnDYu982YQf8",
	kind: "2Lwp5CCmWfR9JLjVdOI3VyVzyTG33UfLTdhXG83FSEvizBtJf21xNT/OIhcAKCRsH6xEabE1UlF41i3r+tuyWU/6YNXbwqCm",
	data: "lRCcy6S3rNKyTVAgB1R7BTyvbThu5OGN5dqUb4rfasr/EBA82IB4R4omJ27T68MLgOFBLb2PwpNBwJv1ugXrByYaRiLhgR8sGYnZI7hetB8vZvQtBgKHBRtTDMg/EuV7jyrDE71TsBrvkw/4nG/PKVDKiTFVDUwSF5tR3qayBUEcxU/k/C3SALps7CPCLVa5BOnrFsWXEBF/41/MTkc09a8ui7uBhh3m2DMFgCX34Bq8RPNc8A6d1VczE/ihso/T086Xb96ew2AeYi3ZhwLSyuzhhV2DGkB5wuaEB/NWJ6umXDmqLNdI1e38SZ6leJ5wAfu1/cXUhOrVOBTpKdMWfCl2Z8kQIApQ8qVT+Tyt4EDJkjbTUlQKWY8bfXhJ5I3RQuKvaSr/BxI=",
};

export const legacyEncryptedEntry = {
	website: "wp4Dwpchw77ChQ/CjxjCs8KLOcK0TkAbMhhZw7HCjVrCg8K4KlVHLsO9eMOpwqHDsH0=",
	username: "I219w7DDncKxwp7CusK+E8O2wpLDmH7DscOEwqszIx94SyLCvQbCt8KNLRHChsONAHozw4A=",
	password: "RwbDj8Oswp1yw4BD4p2jwqhRM8K0w4vCu13CkMO4w7pww6V+STfDtjDChcKRwpEQw7jDjkXDh8K4LMOJ",
	message: "TxpiM8KowpDCrcO6KDLDv8K2LXBxbE/DsnsLQMO9fcOqasK+VEE=",
	folder: "FADDrVTDh100w75gw6vCvWXDgsKPHcOow7vDoCrDicOvU19hd3jDpsKJ",
	favorite: "EsOWIcKtfGvDiMKJwqPDgXbDtcKpZBzCnsK2w4NrwrjDgAzDrMOKwr8=",
	otp: "w7fCslkcwrkmwoPDlsOTwr3DvsOpd0bCtE7CgnXCkh/DsSXCsXw=",
	kind: "wrJ4w5XDjsOhbh/DgMOKworDm8OhwqzClzrCkHIsXATCusOHwrFaWMKxccOcIw==",
	data: "DxjCt8Ogw4p1wrLDg3/DjcK8wplaw5wuUsO4DcO/DMOfQwvDiw==",
};

export const xchacha20poly1305 = {
	key: "808182838485868788898a8b8c8d8e8f909192939495969798999a9b9c9d9e9f",
	associatedData: "passky-diagnostics",
	plaintext: "Passky ✓ diagnostics",
	ciphertext: "QEFCQ0RFRkdISUpLTE1OT1BRUlNUVVZXoW0AhzCJ1LhngVe3n8/6O100BgdmN/1ia9BRzppVM3f6mToXIc8=",
};

export const legacyXChaCha20 = {
	key: "diagnostics-key",
	plaintext: "Passky ✓ legacy",
	ciphertext: "biHDll4jw7ol4pyawptew7/DpBzDq8KKKMO7w4ofw7LDhjsZDMOAJ2sCalvCjMK2b13Cr8OrCsKtw7A=",
};

// RFC 8032, section 7.1, test 2.
export const ed25519 = {
	secretKey: "4ccd089b28ff96da9db6c346ec114e0f5b8a319f35aba624da8cf6ed4fb8a6fb",
	publicKey: "3d4017c3e843895a92b70aa74d1b7ebc9c982ccf2ec4968cc0cd55f12af4660c",
	message: "72",
	signature: "92a009a9f0d4cab8720e820b5f642540a2b27b5416503f8fb3762223ebdb69da085ac1e43e15996e458f3613d0f11d8c387b2eaeb4302aeeb00d291612bb0c00",
};

export const xwing = {
	secretKey: "000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f",
	publicKeySha256: "c9a3565ffde4f72b51661be391ee13e46378d7f06dd5c8bf5af9d2cfb5b8336b",
	ciphertext:
		"HmwjH5y0IlhOPTHJwJj/2MzEr9pb1gHveYxPDxECW0yNsdCQd1/oxG/Rj3lACBOXhdAAFzwP1WRisXq76kHIi8QwDR+DZpwicNyKL+x3sUX513cfxgw5PuS7vCNe38iw/Y3zr3484y6sNvJLfbSTZ2oDeHkBbr7LkoQguOiXPr07gD83LVXOSBQM48U2GFTW0A8vLz0swNrXE22Eb0ExSfOq9/VvoTwAaO5GnEpa5uXViTfKRa0NwCI3NepJj1UN1d4soznB748cQbW4aOX8zDF0VFWv7vcW+gyaXefba/VtYNhrvaS8WTzrwGgUIFNMQe3mtlyOfawrkRSKd7DCbgcj5jbKeLJeBf7+W4U5hn+QSV2tfIUkgyghHeLlH70ZVZARgghdXnEAlk/hPC7UipZgWAV2G3EFo/4MHNfUFmz3tJuVN+yeVp5fXjl/i/n4Eai11Y5dt8+xu4b8y6AZlKJDilz2VLxKkC1Jeid7V1g4gI80KZZhwrexBc3N+48t7TR5Hsfc1g7GZFMktrKECsd5kuLUEtCVaiyeEb4qJzaAdlxNRJhsDCL02kC5WPLPzkZVacayDZEwTrXzLuoJQSPV1+k89fQ3G5qHAQCiUCXoIiPLllmJyyJVJHK7dAmAnUuhiq4uxbxd/2cEH0tUfZdsq/sSZSo7AeNCDBZwF9O7LQgEHv9xKjD0Y++p5XVv04nAdHOZu4Hfi8LRlz2cK0qcvtVPA3NuubPAbTUIJ5KlGRBxFtUJMBBrpqJzR7oLoblsUdMCz+LrswqHAJpjBG0r1apzHBb0sHU6MzzMqiiD6EV/yv6O4kR3+dDlFlYtgTnEeLHi4FDQtSeX8dNNXoZFC1da7MmqdZTNP3B7N6exRhKOzIMEFzxpsqujENxHgboB8GBC0vNdiCa85dKPmwGPMifvDjAVgxlpP3U48E3cFTkDlKRtnUB0x+bvOzLP9ACdajomaBiPHtPGEmMCVt6dpzouqdJxH9kRQLe32qsDOWP4P+mhGSVJIvJVhaWug3pW418LiJNZ2gCOIvqLudX7C+ko2gVylQmF7NacfR963BqHZufGPDCqShpCOGFIVfifF1Jj15A2reJf4BBZbWGZO53syTBBTOKnGvwfZniZHDAG23bO21IpZNZfKp5LXYrkFBv643S+G1zFQSG/L0J3zB8EOJTrSHQYF9f/BiBDiZWq9XAqwE1HKl5CDIAVNbPfYIREcuq8JAYr3zFW4LXpptDT50/dvF25xWlo7p+LFG/4W9tfYsInx0q7X+rYcc3rRogKD8w4obDfLSXvcgSgGbYaZNv7zL3eq2SfzdympKqNky13Pyd09mslsorLibgFckxROvbMjltqZ/uo/pzko3GEQMEMWOZ/CGbhQaigzSwPl1tIJxkCUta05KwuwoL2AHIQM2xaj9TXW6CldqVQI5x0UnrKIL//xGDwsH7WcXb8UQ3p5m30Dl90ZnKK9VJO17ZJDSHJD42SzoDmYA==",
	sharedSecret: "af16dadab05f1ca6fe2b4463fd18de4bf0ddd3f0b94ae714b621c867fdf68713",
};

// RFC 6238, appendix B, at 59 seconds.
export const totp = [
	{ algorithm: "SHA-1", secret: "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ", code: "94287082" },
	{ algorithm: "SHA-256", secret: "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZA", code: "46119246" },
	{
		algorithm: "SHA-512",
		secret: "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNA",
		code: "90693936",
	},
] as const;

// NIST SP 800-38A, F.2.5, first block.
export const aesCbc = {
	key: "603deb1015ca71be2b73aef0857d77811f352c073b6108d72d9810a30914dff4",
	iv: "000102030405060708090a0b0c0d0e0f",
	plaintext: "6bc1bee22e409f96e93d7e117393172a",
	ciphertext: "f58c4c04d6e5f1ba779eabfb5f7bfbd6",
};

// (module (func (export "add") (param i32 i32) (result i32) local.get 0 local.get 1 i32.add))
export const wasmAdd = [
	0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00, 0x01, 0x07, 0x01, 0x60, 0x02, 0x7f, 0x7f, 0x01, 0x7f, 0x03, 0x02, 0x01, 0x00, 0x07, 0x07, 0x01, 0x03, 0x61,
	0x64, 0x64, 0x00, 0x00, 0x0a, 0x09, 0x01, 0x07, 0x00, 0x20, 0x00, 0x20, 0x01, 0x6a, 0x0b,
];
