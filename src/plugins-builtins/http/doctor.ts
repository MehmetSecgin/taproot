import { errorText } from '../../core/error-text.js';
import { DoctorStatus } from '../../types/plugin.js';
import type { DoctorCheck, TapRootPlugin } from '../../types/plugin.js';
import { targetOf } from './target.js';

type DoctorInput = Parameters<NonNullable<TapRootPlugin['doctor']>>[0];

export async function httpDoctor(input: DoctorInput): Promise<DoctorCheck[]> {
  try {
    const target = targetOf(input.datasource);
    return [
      {
        check: 'http config',
        status: DoctorStatus.Ok,
        detail: `${target.origin}, ${target.prefixes.length} path prefix(es); no request sent`,
      },
    ];
  } catch (error) {
    return [{ check: 'http config', status: DoctorStatus.Fail, detail: errorText(error) }];
  }
}
