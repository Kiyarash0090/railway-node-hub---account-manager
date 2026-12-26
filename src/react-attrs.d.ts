import 'react';

/**
 * Non-standard directory-picker attributes used by the source-upload file
 * inputs (DeployModal / NodesView). `webkitdirectory` is supported by all
 * Chromium/WebKit browsers and Firefox; React passes it through to the DOM
 * as-is. Declaring it here keeps the JSX typed instead of casting.
 */
declare module 'react' {
  interface InputHTMLAttributes<T> {
    webkitdirectory?: string;
    directory?: string;
  }
}
