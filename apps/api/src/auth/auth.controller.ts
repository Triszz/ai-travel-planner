import { Body, Controller, HttpCode, Inject, Post } from '@nestjs/common';

import { AuthService } from './auth.service.js';

@Controller('auth')
export class AuthController {
  constructor(@Inject(AuthService) private readonly authService: AuthService) {}

  @Post('register')
  async register(@Body() _body: unknown) {
    void this.authService;
    throw new Error('not implemented');
  }

  @Post('login')
  @HttpCode(200)
  async login(@Body() _body: unknown) {
    void this.authService;
    throw new Error('not implemented');
  }
}
