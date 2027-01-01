import type React from 'react';
import { useEffect, useState } from 'react';
import { Redirect } from 'react-router';
import { peekPostSignInRedirect, takePostSignInRedirect } from './postSignInRedirect';

interface ISignedInRedirectProps {
  to: string;
}

// Peek in the initializer and take in an effect: StrictMode runs the initializer twice,
// so a consuming read there would lose the value on the second run.
const SignedInRedirect: React.FC<ISignedInRedirectProps> = ({ to }) => {
  const [target] = useState(() => peekPostSignInRedirect() ?? to);

  useEffect(() => {
    takePostSignInRedirect();
  }, []);

  return <Redirect to={target} />;
};

export default SignedInRedirect;
