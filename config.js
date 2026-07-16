// BigQuery proxy credentials — server-side only, never sent to the browser.
// On Vercel, set these as Environment Variables (Project Settings > Environment
// Variables). The hardcoded fallbacks keep local `npm start` working out of the box.
module.exports = {
  BQ_API_URL: process.env.BQ_API_URL || 'https://bigqueryquery-umgjp7dweq-uc.a.run.app',
  BQ_TOKEN: process.env.BQ_TOKEN || 'dee07be4392e4b14ab53e5a4915dc9c5ac8db5ffc0d334dd',
  PROJECT: process.env.BQ_PROJECT || 'zingroll-veo3',
  DATASET: process.env.BQ_DATASET || 'analytics_542302943',
  PORT: process.env.PORT || 8787,
};
