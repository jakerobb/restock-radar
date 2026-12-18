import { useEffect, useRef } from 'react';

/**
 * Cloudflare Turnstile, which the subscriber service asks for when an ID is registered, so a script can't make IDs
 * freely. The widget is "managed": it shows a challenge only when Cloudflare is unsure, and stays out of sight
 * otherwise. Its script comes from challenges.cloudflare.com, which the public site's CSP allows (script-src and
 * frame-src).
 */

/** The widget's site key (homelab terraform output restock_radar_turnstile_sitekey); public. Development uses Cloudflare's always-pass test key. */
export const TURNSTILE_SITE_KEY = import.meta.env.DEV ? '1x00000000000000000000AA' : '0x4AAAAAAGxrUmqur8pIUUfB';

/** The action the Worker checks the token was made for. */
const ACTION = 'register';

const SCRIPT = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';

interface TurnstileApi {
  render(el: HTMLElement, options: Record<string, unknown>): string;
  remove(id: string): void;
}

declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

let loading: Promise<TurnstileApi> | undefined;

function load(): Promise<TurnstileApi> {
  if (window.turnstile) {
    return Promise.resolve(window.turnstile);
  }
  loading ??= new Promise<TurnstileApi>((resolve, reject) => {
    const s = document.createElement('script');
    s.src = SCRIPT;
    s.async = true;
    s.onload = () =>
      window.turnstile ? resolve(window.turnstile) : reject(new Error('Turnstile loaded without its API'));
    s.onerror = () => {
      loading = undefined;
      s.remove();
      reject(new Error("Couldn't load Cloudflare's check"));
    };
    document.head.appendChild(s);
  });
  return loading;
}

interface Props {
  /** A token, once the check has passed; null when it expires or fails, and a new one is on its way. */
  onToken: (token: string | null) => void;
  /** The check couldn't run at all. */
  onError: (message: string) => void;
}

export function Turnstile({ onToken, onError }: Props) {
  const box = useRef<HTMLDivElement>(null);
  // The latest callbacks, so the widget isn't made again when they change.
  const cb = useRef({ onToken, onError });
  useEffect(() => {
    cb.current = { onToken, onError };
  });
  useEffect(() => {
    let id: string | undefined;
    let gone = false;
    load().then(
      (api) => {
        if (gone || !box.current) {
          return;
        }
        id = api.render(box.current, {
          sitekey: TURNSTILE_SITE_KEY,
          action: ACTION,
          appearance: 'interaction-only',
          callback: (token: string) => cb.current.onToken(token),
          'expired-callback': () => cb.current.onToken(null),
          // The widget retries by itself.
          'error-callback': () => cb.current.onToken(null),
        });
      },
      (err: Error) => !gone && cb.current.onError(err.message),
    );
    return () => {
      gone = true;
      if (id !== undefined) {
        window.turnstile?.remove(id);
      }
    };
  }, []);
  return <div ref={box} />;
}
