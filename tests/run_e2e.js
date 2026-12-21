// npm test: the three browser suites, one after the other. All always run, so a failure in one
// never hides another; the exit code is 1 when any failed.
const {spawnSync} = require('child_process');
const path = require('path');

let failed = 0;
for (const suite of ['tests_map.js', 'tests_reach.js', 'tests_permutations.js']) {
  console.log(`\n===== ${suite} =====`);
  const r = spawnSync(process.execPath, [path.join(__dirname, suite)], {stdio: 'inherit'});
  if (r.error) console.error(`${suite} could not start: ${r.error.message}`);
  if (r.status !== 0) { failed++; console.log(`===== ${suite} failed (exit ${r.status === null ? 'signal ' + r.signal : r.status}) =====`); }
}
process.exit(failed ? 1 : 0);
