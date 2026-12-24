
import { Test, TestingModule } from '@nestjs/testing';
import { AppController } from './app.controller.js';
import { AppService } from './app.service.js';

describe('AppController', () => {
  let appController: AppController;
  const originalCommit = process.env.RENDER_GIT_COMMIT;

  beforeEach(async () => {
    const app: TestingModule = await Test.createTestingModule({
      controllers: [AppController],
      providers: [AppService],
    }).compile();

    appController = app.get<AppController>(AppController);
  });

  afterEach(() => {
    if (originalCommit === undefined) {
      delete process.env.RENDER_GIT_COMMIT;
    } else {
      process.env.RENDER_GIT_COMMIT = originalCommit;
    }
  });

  describe('root', () => {
    it('should return "Hello World!"', () => {
      expect(appController.getHello()).toBe('Hello World!');
    });
  });

  describe('version', () => {
    it('should return the deployment commit', () => {
      process.env.RENDER_GIT_COMMIT = 'abc123456789';

      expect(appController.getVersion()).toEqual({
        commit: 'abc123456789',
      });
    });

    it('should return null when commit is unavailable', () => {
      delete process.env.RENDER_GIT_COMMIT;

      expect(appController.getVersion()).toEqual({
        commit: null,
      });
    });

    it('should return null when commit is empty', () => {
      process.env.RENDER_GIT_COMMIT = '   ';

      expect(appController.getVersion()).toEqual({
        commit: null,
      });
    });
  });
});
