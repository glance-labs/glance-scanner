function applyPresentationFontPolicy(policy, fontPolicy) {
  if (fontPolicy.basis === "unspecified") return;
  // Callers cannot bypass this with layoutArgs; only the validated task policy
  // supplies these flags. Script/source exceptions replace the old one-family test.
  if (fontPolicy.basis !== "default" || Object.keys(fontPolicy.scriptFonts).length) {
    for (let index = policy.length - 1; index >= 0; index -= 1) {
      if (policy[index] === "--require-uniform-font-family") policy.splice(index, 1);
    }
  }
  if (fontPolicy.basis === "default") {
    policy.push("--required-default-font-family", fontPolicy.families[0]);
  } else {
    for (const family of fontPolicy.families) policy.push("--approved-font-family", family);
  }
  for (const [script, family] of Object.entries(fontPolicy.scriptFonts)) {
    policy.push("--approved-script-font", `${script}=${family}`);
  }
