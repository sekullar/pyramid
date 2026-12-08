// Announces this PC on the local network as _pyramid._tcp (mDNS / DNS-SD), so the phone can find it by name when the router
// has given the PC a new address. Only name and port are public; nothing is trusted until the sealed hello with the
// pairing key succeeds (a stranger gets a plain 404). Returns a function that stops the announcement.

// Letters (also Turkish ones), digits, space, dot, dash and underscore stay; anything else is dropped.
function serviceName(pcName) {
  const clean = String(pcName).replace(/[^\p{L}\p{N} ._-]/gu, '').trim().slice(0, 40);
  return `Pyramid-${clean || 'PC'}`;
}

function advertise({ name, port }) {
  const { Bonjour } = require('bonjour-service');
  const bonjour = new Bonjour();
  const svc = bonjour.publish({ name: serviceName(name), type: 'pyramid', protocol: 'tcp', port });
  return () => {
    try {
      svc.stop?.();
      bonjour.destroy();
    } catch {}
  };
}

module.exports = { advertise, serviceName };
