import { useEffect, useRef, useState } from 'react';
import { getAiApi, type AiParseResult, type AiToolParameter } from '@/app/aiApi';

/** The pause in typing after which the code is read again. */
export const PARSE_DEBOUNCE_MS = 400;

type LastGood = { functions: string[]; parameters: AiToolParameter[]; entry_found: boolean };

/**
 * Reads the entry-function picker and the parameters from the editor's (unsaved) code: once
 * typing pauses, aborting the previous read. The last result without a syntax error is sent
 * back, so a typo keeps showing the last good functions and parameters.
 */
export function useToolParse(language: string, source: string, entry: string): AiParseResult | null {
  const [result, setResult] = useState<AiParseResult | null>(null);
  const lastGood = useRef<LastGood | null>(null);

  useEffect(() => {
    if (!language || !source.trim()) return undefined;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      getAiApi()
        .parseCustomTool(
          { language, source_code: source, entry_function: entry, last_good: lastGood.current },
          controller.signal
        )
        .then(
          (found) => {
            if (controller.signal.aborted) return;
            if (found.syntax_error === null) {
              lastGood.current = {
                functions: found.functions,
                parameters: found.parameters,
                entry_found: found.entry_found,
              };
            }
            setResult(found);
          },
          // A failed read keeps the last answer; the next edit reads again.
          () => undefined
        );
    }, PARSE_DEBOUNCE_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [language, source, entry]);

  return language && source.trim() ? result : null;
}
