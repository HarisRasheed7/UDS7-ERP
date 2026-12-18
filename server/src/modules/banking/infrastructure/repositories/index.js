'use strict';

module.exports = {
  ...require('./bankingCommon.repository'),
  ...require('./bankAccountInstrument.repository'),
  ...require('./bankTransactionTransfer.repository'),
  ...require('./bankStatementReconciliation.repository')
};
