# HeLm analysis before project installation

The installer host can run analysis before a project marker or kit exists.
It selects the target directory, slug, exact project-relative source files
and interview answers. Each selected file has a source ID, authority and
status in the existing blueprint format. Source paths use forward slashes.
The host takes a bounded snapshot of regular UTF-8 files, rejects traversal
and path aliases, and hashes the original bytes with SHA-256. The total
source content is limited to 48 KiB. The execution job limits the encoded
packet separately.

## Model-assisted route

Call `createAnalysisHost` with the project root, a private empty working
directory, a private job journal and an explicitly approved noninteractive
route. Use disjoint directories for the target, process and journal.
The route must enforce tool restrictions and fresh model context.
The host only supplies the selected texts, hashes, source metadata, answers
and result schema. The working directory and packet filtering provide
separation. Native provider permissions enforce tool access.

Call `start(requestId, deadline, request)` to submit the analysis job and
use `status(jobId)` or `cancel(jobId)` to manage it. The model returns a
blueprint, references by source ID and SHA-256, and open questions. Native
providers can encode the proposal as the string output of their job envelope.
The host attaches the original evidence and answer fingerprint to the
validated job result. Call `preview(jobId, request)` to check the result against
the current files and the submitted answers.

## Manual route and approval

Call `previewManualBlueprint(root, request, blueprint)` with a prepared
blueprint to produce an equivalent preview with no provider call. Both
routes validate the existing blueprint schema, the selected slug, and the
source references. Cited source metadata must match the user's selection.
Open questions yield `needs-answers`. Submit a fresh analysis after recording
the answers.

Show the proposal and its digest to the user. After explicit approval, call
`requireBlueprintApproval(root, request, proposal, approvedDigest)` before
installation. The function re-reads the source files and checks the digest
against the exact request and proposal. A change to source bytes, answers or
blueprint requires a new approval. Treat the approved digest as an installer
input from a trusted approval surface. Generated-file writes and native
activation require their own approvals.
