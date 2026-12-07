import { Body, Controller, Get, Headers, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser, Public } from '../../common/decorators/auth.decorators';
import { AuthenticatedUser } from '../../common/types/auth-user.type';
import {
  CompletePasswordSetupDto,
  ForgotPasswordDto,
  LoginDto,
  RefreshTokenDto,
  RegisterEmployeeDto,
  RegistrationStatusLookupDto,
  ResendVerificationDto,
  VerifyEmailTokenDto,
} from './auth.dto';
import { AuthService } from './auth.service';

@ApiTags('Auth')
@Controller('auth')
export class AuthController {
  constructor(private readonly authService: AuthService) {}

  @Public()
  @Post('login')
  login(@Body() dto: LoginDto) {
    return this.authService.login(dto);
  }

  @Public()
  @Post('register')
  @ApiOperation({ summary: 'Submit approval-first employee registration request using normalized roster lookup' })
  register(@Body() dto: RegisterEmployeeDto) {
    return this.authService.register(dto);
  }

  @Public()
  @Post('registration-status')
  @ApiOperation({ summary: 'Retrieve authorized status of a submitted account creation request using its status token' })
  registrationStatus(@Body() dto: RegistrationStatusLookupDto) {
    return this.authService.lookupRegistrationStatus(dto);
  }

  @Public()
  @Post('refresh')
  refresh(@Body() dto: RefreshTokenDto) {
    return this.authService.refresh(dto);
  }

  @Public()
  @Post('forgot-password')
  @ApiOperation({ summary: 'Request password recovery email for active, approved, email-verified accounts' })
  forgotPassword(@Body() dto: ForgotPasswordDto) {
    return this.authService.forgotPassword(dto);
  }

  @Public()
  @Post('verify-email-token')
  @ApiOperation({ summary: 'Verify a Supabase email token_hash (invite, recovery, or signup) without client-side Supabase keys' })
  verifyEmailToken(@Body() dto: VerifyEmailTokenDto) {
    return this.authService.verifyEmailToken(dto);
  }

  @Public()
  @Post('complete-password-setup')
  @ApiOperation({ summary: 'Complete initial account setup or password recovery using a Supabase recovery/invite token' })
  completePasswordSetup(@Body() dto: CompletePasswordSetupDto) {
    return this.authService.completePasswordSetup(dto);
  }

  @Public()
  @Post('resend-verification')
  resendVerification(@Body() dto: ResendVerificationDto) {
    return this.authService.resendVerification(dto);
  }

  @ApiBearerAuth()
  @Post('logout')
  logout(@CurrentUser() user: AuthenticatedUser, @Headers('authorization') authorization: string) {
    return this.authService.logout(user.id, authorization.slice(7).trim());
  }

  @ApiBearerAuth()
  @Get('me')
  me(@CurrentUser() user: AuthenticatedUser) {
    return user;
  }
}
