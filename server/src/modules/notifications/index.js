'use strict';

const { registerNotificationRoutes } = require('./api/notification.routes');
const notificationService = require('./application/notification.service');
const notificationDomain = require('./domain/engine');
const notificationTemplates = require('./domain/templates');
const { createNotificationChannelRegistry } = require('./infrastructure/providers/channelRegistry');
const { NotificationStreamBroker } = require('./infrastructure/realtime/streamBroker');

module.exports = {
  registerNotificationRoutes,
  notificationService,
  notificationDomain,
  notificationTemplates,
  createNotificationChannelRegistry,
  NotificationStreamBroker
};
