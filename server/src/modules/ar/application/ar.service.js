'use strict';

module.exports = {
  ...require('./arInvoice.service'),
  ...require('./arReceipt.service'),
  ...require('./arCollections.service')
};
