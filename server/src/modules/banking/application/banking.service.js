'use strict';

module.exports = {
  ...require('./bankAccountInstrument.service'),
  ...require('./bankTransactionTransfer.service'),
  ...require('./bankReconciliation.service')
};
