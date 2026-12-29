'use strict';

// Simulate LiteSpeed's first listen interception, with a separate listener per worker.
const { Server } = require('node:http');
const listen = Server.prototype.listen;
Server.prototype.listen = function (options, callback) {
    if (options.fd !== 0) throw new Error('Expected the LiteSpeed listener.');
    return listen.call(this, process.env.LSNODE_SOCKET, callback);
};
require(process.argv[2]);
