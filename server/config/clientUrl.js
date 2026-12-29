// Google sign-in sends the login token to this address, so only our own sites are allowed.
const allowed = () => [
  process.env.CLIENT_URL,
  'https://banking-app-one-jet.vercel.app',
  'http://localhost:5173',
  'http://localhost:3000',
].filter(Boolean).map((url) => url.replace(/\/$/, ''));

exports.safeClientUrl = (requested) => {
  const urls = allowed();
  return urls.includes(requested) ? requested : urls[0];
};
