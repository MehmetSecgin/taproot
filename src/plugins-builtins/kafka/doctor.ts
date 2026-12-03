import { classifyExecutorDoctorCode } from '../../core/executor-errors.js';
import { errorText } from '../../core/error-text.js';
import { DoctorStatus } from '../../types/plugin.js';
import type { DoctorCheck, TapRootPlugin } from '../../types/plugin.js';
import { truncateDetail } from '../_shared/truncate-detail.js';
import { withAdmin } from './admin.js';

const CHECK_NAME = 'kafka metadata';

export async function pingKafka(input: Parameters<NonNullable<TapRootPlugin['doctor']>>[0]): Promise<DoctorCheck[]> {
  try {
    const count = await withAdmin({
      datasource: input.datasource,
      creds: input.credentials,
      options: { signal: undefined },
      run: async (admin) => {
        const names = await admin.listTopics();
        return names.length;
      },
    });
    return [{ check: CHECK_NAME, status: DoctorStatus.Ok, detail: `broker answered; ${count} topic(s)` }];
  } catch (error) {
    const detail = truncateDetail(errorText(error));
    return [{ check: CHECK_NAME, status: DoctorStatus.Fail, detail, code: classifyExecutorDoctorCode(detail) }];
  }
}
