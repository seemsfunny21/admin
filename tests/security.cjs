const assert=require("node:assert/strict"),fs=require("node:fs");
const html=fs.readFileSync("index.html","utf8");
// Login screen is generic: no administrator name before auth.
assert.ok(html.includes("Σύνδεση αποκλειστικά για τον διαχειριστή"));
// No Supabase dashboard link in the initial HTML; links are built after login.
assert.ok(!html.includes("dashboard/project"));
assert.ok(html.includes('id="dashboardLinks"'));
assert.ok(html.includes("function renderDashboardLinks()"));
assert.ok(html.includes("if(!token)return;const titles="));
// Links rendered on login success and cleared on reset/logout.
assert.ok(html.includes("render();renderDashboardLinks();notice("));
assert.ok(html.includes("notice(msg);renderDashboardLinks()"));
console.log("Admin security checks passed");
