const { apiHandler } = require('../lib/api');

// Catch-all serverless function for every /api/* route. Vercel passes Node-style
// (req, res) objects, so the existing handler (which uses res.writeHead/res.end
// and reads req.url) works unchanged.
module.exports = async (req, res) => {
  const handled = await apiHandler(req, res);
  if (!handled) {
    res.statusCode = 404;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ error: 'not found' }));
  }
};
