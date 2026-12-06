import { Body, Controller, HttpCode, Inject, Post } from '@nestjs/common';

import { parseLoginBody, parseRegisterBody } from './auth.validation.js';
import { AuthService } from './auth.service.js';

@Controller('auth')
export class AuthController {
  constructor(@Inject(AuthService) private readonly authService: AuthService) {}

  @Post('register')
  async register(@Body() body: unknown) {
    return this.authService.register(parseRegisterBody(body));
  }

  @Post('login')
  @HttpCode(200)
  async login(@Body() body: unknown) {
    return this.authService.login(parseLoginBody(body));
  }
}
