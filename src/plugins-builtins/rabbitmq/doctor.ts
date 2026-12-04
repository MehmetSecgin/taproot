import { classifyExecutorDoctorCode } from '../../core/executor-errors.js';
import { errorText } from '../../core/error-text.js';
import { DoctorStatus } from '../../types/plugin.js';
import type { DoctorCheck, TapRootPlugin } from '../../types/plugin.js';
import { truncateDetail } from '../_shared/truncate-detail.js';
import { DEFAULT_TIMEOUT_MS, HTTP_NOT_FOUND } from './constants.js';
import { basicAuth, originOf, vhostSegment } from './endpoint.js';
import { getJson } from './http.js';
import type { RequestContext } from './http.js';

const VHOST_MISSING: DoctorCheck = {
  check: 'rabbitmq vhost',
  status: DoctorStatus.Fail,
  detail: 'vhost not found',
  code: 'executor_unknown_target',
};
const MANAGEMENT_OK: DoctorCheck = {
  check: 'rabbitmq management',
  status: DoctorStatus.Ok,
  detail: 'whoami and vhost reachable; no message read',
};

type DoctorInput = Parameters<NonNullable<TapRootPlugin['doctor']>>[0];

async function runDoctor(input: DoctorInput): Promise<DoctorCheck[]> {
  const context: RequestContext = {
    origin: originOf(input.datasource),
    auth: basicAuth(input.credentials),
    signal: AbortSignal.timeout(DEFAULT_TIMEOUT_MS),
    timeoutMs: DEFAULT_TIMEOUT_MS,
  };
  await getJson(context, '/api/whoami');
  const vhost = await getJson(context, `/api/vhosts/${vhostSegment(input.datasource)}`);
  return [vhost.status === HTTP_NOT_FOUND ? VHOST_MISSING : MANAGEMENT_OK];
}

function failureCheck(error: unknown): DoctorCheck {
  const detail = truncateDetail(errorText(error));
  return {
    check: 'rabbitmq management',
    status: DoctorStatus.Fail,
    detail,
    code: classifyExecutorDoctorCode(detail),
  };
}


export async function rabbitmqDoctor(input: DoctorInput): Promise<DoctorCheck[]> {
  try {
    return await runDoctor(input);
  } catch (error) {
    return [failureCheck(error)];
  }
}
