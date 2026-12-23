import { clip } from './common.mjs';

export const active = (r) => ['pending', 'running'].includes(r.status);
export function reviewView(r, local = false, t) {
  const { id, kind, title, at, status, until, error, result } = r;
  const output = { id, kind, title, at, status, until, error };
  if (local) {
    output.session = r.session;
    output.mode = r.mode;
    output.restoreId = r.restoreId;
    output.importPath = r.importPath;
    if (active(r)) output.verifyCommand = r.verifyCommand;
    output.branch = r.branch;
    output.parent = r.parent;
    output.verification = r.result?.verification;
    output.passed = result?.passed;
    output.failure = result?.failure;
    if (active(r)) output.detail = r.detail;
    if (result && kind !== 'read') {
      const { image, ...rest } = result;
      output.jobId = result.jobId;
      output.verificationReviewId = result.verificationReviewId;
      output.verificationError = result.verificationError;
      // Format the local display before clipping. Raw MCP responses remain unchanged.
      const text = JSON.stringify(t ? t.details(rest) : rest, null, 2);
      output.output =
        t && text.length > 6000 ? text.slice(0, 6000) + '\n… [' + t('truncated') + ']' : clip(text, 6000);
      output.screenshot = !!image;
    }
  } else {
    output.result = result;
    if (status === 'pending')
      output.next =
        'Await the operator’s local decision. Do not resubmit. Poll review_status with this id.';
  }
  return output;
}
