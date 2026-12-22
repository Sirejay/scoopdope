import { PushNotificationsService } from './push-notifications.service';
import { PushQueueStatus } from './push-notification-queue.entity';

describe('PushNotificationsService – rate-limit retry', () => {
  let service: PushNotificationsService;
  let sendNotificationMock: jest.Mock;
  let queueRepo: { save: jest.Mock; update: jest.Mock; find: jest.Mock; create: jest.Mock };
  let subscriptionRepo: { find: jest.Mock; findOne: jest.Mock; remove: jest.Mock };
  let metrics: { incrementPushSent: jest.Mock; incrementPushFailed: jest.Mock; incrementPushRateLimited: jest.Mock };

  beforeEach(() => {
    sendNotificationMock = jest.fn();

    jest.mock('web-push', () => ({
      setVapidDetails: jest.fn(),
      sendNotification: sendNotificationMock,
    }));

    queueRepo = {
      save: jest.fn(async (e) => ({ ...e, id: 'job-1' })),
      update: jest.fn().mockResolvedValue(undefined),
      find: jest.fn().mockResolvedValue([]),
      create: jest.fn((e) => e),
    };

    subscriptionRepo = {
      find: jest.fn().mockResolvedValue([
        { userId: 'u1', endpoint: 'https://ep', keys: { p256dh: 'k', auth: 'a' } },
      ]),
      findOne: jest.fn().mockResolvedValue(
        { userId: 'u1', endpoint: 'https://ep', keys: { p256dh: 'k', auth: 'a' } },
      ),
      remove: jest.fn().mockResolvedValue(undefined),
    };

    metrics = {
      incrementPushSent: jest.fn(),
      incrementPushFailed: jest.fn(),
      incrementPushRateLimited: jest.fn(),
    };

    const configService = { get: jest.fn((key: string) => {
      if (key === 'vapid.publicKey') return 'pubkey';
      if (key === 'vapid.privateKey') return 'privkey';
      return undefined;
    })};

    service = new PushNotificationsService(
      configService as any,
      subscriptionRepo as any,
      queueRepo as any,
      metrics as any,
    );
    // mark VAPID configured to skip the guard
    (service as any).vapidConfigured = true;
  });

  it('retries on 429 twice then succeeds, incrementing rate-limited counter twice and sent counter once', async () => {
    let callCount = 0;
    sendNotificationMock.mockImplementation(() => {
      callCount += 1;
      if (callCount <= 2) {
        const err: any = new Error('Too Many Requests');
        err.statusCode = 429;
        err.headers = {};
        return Promise.reject(err);
      }
      return Promise.resolve();
    });

    const job: any = {
      id: 'job-1',
      userId: 'u1',
      endpoint: 'https://ep',
      payload: JSON.stringify({ title: 'Test', body: 'Hello' }),
      status: PushQueueStatus.PENDING,
      attempts: 0,
    };

    const sub = { userId: 'u1', endpoint: 'https://ep', keys: { p256dh: 'k', auth: 'a' } };

    await (service as any).deliverJob(job, sub);

    expect(sendNotificationMock).toHaveBeenCalledTimes(3);
    expect(metrics.incrementPushRateLimited).toHaveBeenCalledTimes(2);
    expect(metrics.incrementPushSent).toHaveBeenCalledTimes(1);
    expect(queueRepo.update).toHaveBeenCalledWith(
      'job-1',
      expect.objectContaining({ status: PushQueueStatus.SENT }),
    );
  });

  it('removes subscription and does not retry on 410 (DeviceNotRegistered)', async () => {
    const err: any = new Error('Gone');
    err.statusCode = 410;
    sendNotificationMock.mockRejectedValue(err);

    const job: any = {
      id: 'job-2',
      userId: 'u1',
      endpoint: 'https://ep',
      payload: JSON.stringify({ title: 'T', body: 'B' }),
      status: PushQueueStatus.PENDING,
      attempts: 0,
    };

    const sub = { userId: 'u1', endpoint: 'https://ep', keys: { p256dh: 'k', auth: 'a' } };

    await (service as any).deliverJob(job, sub);

    expect(sendNotificationMock).toHaveBeenCalledTimes(1);
    expect(subscriptionRepo.remove).toHaveBeenCalledWith(sub);
    expect(metrics.incrementPushFailed).toHaveBeenCalledWith('expired');
    expect(metrics.incrementPushSent).not.toHaveBeenCalled();
  });
});
