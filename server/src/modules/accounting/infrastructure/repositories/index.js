'use strict';

module.exports = {
  ...require('./glCommon.repository'),
  ...require('./coaPeriodRate.repository'),
  ...require('./journalLedger.repository')
};
