'use strict';

module.exports = {
  ...require('./crmCommon.repository'),
  ...require('./leadContact.repository'),
  ...require('./opportunity.repository'),
  ...require('./activitySegment.repository')
};
