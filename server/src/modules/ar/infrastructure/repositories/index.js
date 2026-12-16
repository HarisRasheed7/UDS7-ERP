'use strict';

module.exports = {
  ...require('./arCommon.repository'),
  ...require('./arInvoice.repository'),
  ...require('./arReceipt.repository'),
  ...require('./arCollections.repository')
};
