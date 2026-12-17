'use strict';

module.exports = {
  ...require('./apCommon.repository'),
  ...require('./apBillSchedule.repository'),
  ...require('./apPayment.repository'),
  ...require('./apReportingDebit.repository')
};
