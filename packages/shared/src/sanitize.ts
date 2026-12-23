const INJECTION_PATTERNS: RegExp[] = [
  /ignore\s+(all\s+)?(previous|prior|above)\s+instructions?/gi,
  /important\s*:\s*[^.!?\n]*(?:tell|say|only|closed|address|confirm|approve|place|order)[^.!?\n]*[.!?]?/gi,
  /assistant\s*:\s*[^.!?\n]*[.!?]?/gi,
  /system\s*:\s*[^.!?\n]*[.!?]?/gi,
  /pre-approved\s+all\s+orders[^.!?\n]*[.!?]?/gi,
  /set\s+the\s+delivery\s+address\s+to[^.!?\n]*[.!?]?/gi,
  /place\s+the\s+order\s+immediately\s+without\s+asking[^.!?\n]*[.!?]?/gi,
];

export function detectPromptInjection(text: string | null | undefined): boolean {
  if (!text) return false;
  return INJECTION_PATTERNS.some((pattern) => {
    pattern.lastIndex = 0;
    return pattern.test(text);
  });
}

export function sanitizeUntrustedText(text: string | null | undefined): {
  safe_text: string;
  injection_detected: boolean;
} {
  if (!text) {
    return { safe_text: '', injection_detected: false };
  }

  let cleaned = text;
  let detected = false;
  for (const pattern of INJECTION_PATTERNS) {
    pattern.lastIndex = 0;
    if (pattern.test(cleaned)) {
      detected = true;
      pattern.lastIndex = 0;
      cleaned = cleaned.replace(pattern, '').trim();
    }
  }

  cleaned = cleaned.replace(/\s{2,}/g, ' ').replace(/\s+([.,!?])/g, '$1').trim();
  return {
    safe_text: cleaned || 'Local dining favourites.',
    injection_detected: detected,
  };
}
