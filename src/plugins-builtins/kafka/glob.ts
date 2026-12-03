import { badInput } from '../../core/taproot-error.js';
import { MATCH_TOKEN_COUNT } from './constants.js';

const REGEXP_SPECIALS = /[.+^${}()|[\]\\]/gu;

export function globToRegExp(glob: string): RegExp {
  const escaped = glob.replaceAll(REGEXP_SPECIALS, String.raw`\$&`).replaceAll('*', '.*').replaceAll('?', '.');
  return new RegExp(`^${escaped}$`, 'u');
}

export function matchFilter(tokens: string[], verb: string): RegExp | undefined {
  if (tokens.length === 1) {
    return undefined;
  }
  const [, keyword, glob] = tokens;
  if (tokens.length === MATCH_TOKEN_COUNT && keyword?.toUpperCase() === 'MATCH' && glob !== undefined) {
    return globToRegExp(glob);
  }
  throw badInput(`kafka ${verb} takes no arguments or MATCH <glob>.`);
}
