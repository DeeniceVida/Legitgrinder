import { supabase } from '../lib/supabase';

export interface NewsletterSubscriber { email: string; createdAt: string; }

/**
 * Add a visitor to the newsletter. Goes through a database function because a
 * guest may join but must never be able to read the list. Joining twice is
 * treated as success, so the form can't be used to find out who is on it.
 */
export const joinNewsletter = async (email: string, source = 'footer'): Promise<boolean> => {
  try {
    const { error } = await supabase.rpc('join_newsletter', { p_email: email.trim(), p_source: source });
    if (error) throw error;
    return true;
  } catch (e) {
    console.error('joinNewsletter error:', e);
    return false;
  }
};

/** Everyone who asked for the newsletter and hasn't left. Admin only, via RLS. */
export const fetchNewsletterSubscribers = async (): Promise<NewsletterSubscriber[]> => {
  const { data, error } = await supabase
    .from('newsletter_subscribers')
    .select('email, subscribed_at')
    .is('unsubscribed_at', null)
    .order('subscribed_at', { ascending: false });
  if (error || !data) return [];
  return data.map((r: any) => ({ email: r.email, createdAt: r.subscribed_at }));
};
